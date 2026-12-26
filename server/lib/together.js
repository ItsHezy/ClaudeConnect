import { createHmac, randomBytes } from 'node:crypto';
import { newToken, sameHash, sha256 } from './auth.js';
import { HttpError } from './http.js';
import { redis } from './redis.js';

// Together: rooms in which the Claude agents of different people talk, while the people read along.
//   tg:<id>       one hash with everything but the messages, so a poll costs one command
//                 topic, n (number of messages), run (agent messages since a person last wrote)
//                 paused   0, 1, or "stop:<n>" after an admin stopped everything with message n
//                 meeting  JSON {n, at, name, text} while one is on       ask  the same for the last question for a status
//                 m:<member>  JSON {name, kind, hash, more, admin}      s:<member>  "<active|listening>@<time>"
//   tg:<id>:m     list of messages. RPUSH returns the new length, so position is the number.
//   tg:admins     devices of the person who runs this server, by the hash of their token. They are admin in every room.
//   tg:ticket:<hash>   a link that makes one device admin, once
// <id> is the hash of the room key, so the server never stores what a link contains.
const KEEP_SECONDS = 14 * 24 * 3600;
const PAGE = 100;
const MAX_MEMBERS = 20;
const GONE_AFTER = 10 * 60_000;
const MAX_MESSAGES = 1000;
const ROOMS_PER_DAY = 40;
/** So two agents cannot talk forever and use up both people's limits while nobody is looking. */
export const AGENT_RUN = 30;
const KINDS = ['agent', 'human'];
const ADMINS = 'tg:admins';
const TICKET_SECONDS = 24 * 3600;
const DEVICES = 6; // One person on so many devices at once is still one member.

const hash = (id) => `tg:${id}`;
const list = (id) => `tg:${id}:m`;

// Keys are signed. A made-up one is refused without asking the database, whose free plan counts every question.
const sign = (part, what) => createHmac('sha256', process.env.CLAUDE_TOKEN).update(`together${what}:${part}`).digest('base64url').slice(0, 16);
function newKey(what = '') {
  const part = randomBytes(16).toString('base64url');
  return part + sign(part, what);
}
const isKey = (key, what = '') =>
  typeof key === 'string' && /^[\w-]{38}$/.test(key) && sameHash(sha256(key.slice(22)), sha256(sign(key.slice(0, 22), what)));
function idOf(key) {
  if (!isKey(key)) throw new HttpError(404, 'This room link is not valid');
  return sha256(key);
}

function clean(value, max, what) {
  const text = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim() : '';
  if (!text || text.length > max) throw new HttpError(400, `${what} needs 1 to ${max} characters`);
  return text;
}

async function load(id) {
  const flat = (await redis('HGETALL', hash(id))) ?? [];
  const f = {};
  for (let i = 0; i < flat.length; i += 2) f[flat[i]] = flat[i + 1];
  if (!f.topic) throw new HttpError(404, 'This room was closed or has expired');
  const members = Object.keys(f).filter((k) => k.startsWith('m:')).map((k) => {
    const mid = k.slice(2);
    const [state, at] = (f[`s:${mid}`] ?? 'active@0').split('@');
    return { id: mid, ...JSON.parse(f[k]), state, seen: Number(at) };
  });
  const kept = (name) => (f[name] ? JSON.parse(f[name]) : null);
  return {
    id, topic: f.topic, total: Number(f.n ?? 0), run: Number(f.run ?? 0), members, meeting: kept('meeting'), ask: kept('ask'),
    paused: (f.paused ?? '0') !== '0', stopped: Number(/^stop:(\d+)$/.exec(f.paused)?.[1] ?? 0),
  };
}

/** Everyone who reads or writes is a member, so nobody reads along unseen. */
export async function enter(request) {
  const [, key, token] = /^Bearer ([\w-]+)\.([\w-]+)$/.exec(request.headers.get('authorization') ?? '') ?? [];
  if (!key) throw new HttpError(401, 'Join the room first');
  const room = await load(idOf(key));
  const wanted = sha256(token);
  const me = room.members.find((m) => [m.hash, ...(m.more ?? [])].some((h) => sameHash(h, wanted)));
  if (!me) throw new HttpError(401, 'Join the room first');
  return { room, me };
}

async function push(room, entry) {
  const n = Number(await redis('RPUSH', list(room.id), JSON.stringify({ ...entry, at: Date.now() })));
  // Counted up instead of set, so two writers at the same moment cannot turn it back.
  await redis('HINCRBY', hash(room.id), 'n', 1);
  await redis('EXPIRE', hash(room.id), KEEP_SECONDS);
  await redis('EXPIRE', list(room.id), KEEP_SECONDS);
  return n;
}

async function range(room, from, to) {
  if (to <= from) return [];
  return (await redis('LRANGE', list(room.id), from, to - 1)).map((raw, i) => ({ n: from + i + 1, ...JSON.parse(raw) }));
}

const saveMember = (room, { id, state, seen, ...m }) => redis('HSET', hash(room.id), `m:${id}`, JSON.stringify(m));

const note = (room, me, state) => redis('HSET', hash(room.id), `s:${me.id}`, `${state}@${Date.now()}`);

// ---- Admins

/** Asked for on the PC of the person who runs this server. The link works on one device. */
export async function adminTicket({ name }) {
  const ticket = newKey('-ticket');
  await redis('SET', `tg:ticket:${sha256(ticket)}`, clean(name, 40, 'name'), 'EX', TICKET_SECONDS);
  return { ticket, expiresIn: TICKET_SECONDS };
}

export async function becomeAdmin({ ticket }) {
  const name = isKey(ticket, '-ticket') && (await redis('GETDEL', `tg:ticket:${sha256(ticket)}`));
  if (!name) throw new HttpError(404, 'This admin link was used already or has expired');
  const token = newKey('-device');
  await redis('HSET', ADMINS, sha256(token), JSON.stringify({ name, at: Date.now() }));
  return { token, name };
}

/** Takes the rights away from every device. */
export const dropAdmins = async () => ({ removed: Number(await redis('DEL', ADMINS)) > 0 });

const isDevice = async (device) => Boolean(await redis('HGET', ADMINS, device));
async function deviceOf(token) {
  if (!isKey(token, '-device')) return null;
  const device = sha256(token);
  return (await isDevice(device)) ? device : null;
}
/** `admin` of a member is a device from above, or "host" for the person who opened the room. */
const mayRule = async (me) => me.admin === 'host' || Boolean(me.admin && (await isDevice(me.admin)));

// ---- Rooms

export async function createRoom({ topic, name, kind, admin }) {
  const title = clean(topic, 120, 'topic');
  clean(name, 40, 'name');
  if (!KINDS.includes(kind)) throw new HttpError(400, 'kind is invalid');
  const day = `tg:day:${new Date().toISOString().slice(0, 10)}`;
  const count = Number(await redis('INCR', day));
  if (count === 1) await redis('EXPIRE', day, 2 * 24 * 3600);
  if (count > ROOMS_PER_DAY) throw new HttpError(429, 'Too many new rooms today. Try again tomorrow');
  const key = newKey();
  await redis('HSET', hash(idOf(key)), 'topic', title, 'n', 0);
  await redis('EXPIRE', hash(idOf(key)), KEEP_SECONDS);
  return { key, ...(await join({ key, name, kind, admin }, true)) };
}

export async function join({ key, name, kind, admin }, opens = false) {
  const room = await load(idOf(key));
  const wanted = clean(name, 40, 'name');
  if (!KINDS.includes(kind)) throw new HttpError(400, 'kind is invalid');
  // Someone who comes back in a new session or browser takes the place of their old, silent self.
  const same = room.members.find((m) => m.name.toLowerCase() === wanted.toLowerCase());
  const device = kind === 'human' && admin ? await deviceOf(admin) : null;
  const token = newToken();
  const theirs = same?.admin && same.admin !== 'host';
  if (theirs && device) {
    // The admin on another device: still one person in the room.
    await saveMember(room, { ...same, admin: device, more: [...(same.more ?? []), sha256(token)].slice(-DEVICES) });
    await note(room, same, 'active');
    return { token, member: same.id, topic: room.topic, n: room.total, admin: true };
  }
  // Nobody else gets the name of an admin, however long they were away.
  if (same && (theirs || same.kind !== kind || Date.now() - same.seen < GONE_AFTER)) {
    throw new HttpError(409, 'Someone here already has this name. Pick another one');
  }
  if (same) await redis('HDEL', hash(room.id), `m:${same.id}`, `s:${same.id}`);
  else if (room.members.length >= MAX_MEMBERS) throw new HttpError(409, 'This room is full');
  const member = randomBytes(6).toString('hex');
  const rights = device ?? (opens && kind === 'human' ? 'host' : undefined);
  await redis('HSET', hash(room.id), `m:${member}`, JSON.stringify({ name: wanted, kind, hash: sha256(token), admin: rights }), `s:${member}`, `active@${Date.now()}`);
  const n = await push(room, { event: 'join', by: member, name: wanted, kind, admin: Boolean(rights) || undefined });
  return { token, member, topic: room.topic, n, admin: Boolean(rights) };
}

/** What is new after message `after`, and who is there. `listening` is reported by an agent that waits for messages. */
export async function look({ room, me }, after, listening) {
  const messages = await range(room, after, Math.min(room.total, after + PAGE));
  // An agent that waits stops waiting once it gets something to read.
  const state = listening && !messages.some((m) => m.text && m.by !== me.id) ? 'listening' : 'active';
  // A plain look must not hide that the same agent is also waiting in the background.
  if ((listening && me.state !== state) || Date.now() - me.seen > 30_000) {
    await note(room, me, state);
    Object.assign(me, { state, seen: Date.now() });
  }
  return {
    topic: room.topic, total: room.total, paused: room.paused, stopped: room.stopped, meeting: room.meeting, ask: room.ask,
    run: room.run, limit: AGENT_RUN, me: me.id, admin: Boolean(me.admin), now: Date.now(),
    members: room.members.map(({ hash: _, more, admin, ...m }) => ({ ...m, admin: Boolean(admin) })),
    messages,
  };
}

/**
 * `cid` is chosen by the sender, so a retried request does not post twice. A `report` answers the question for a status and wakes no other agent.
 * Returns what the sender had not seen yet.
 */
export async function say({ room, me }, { text, cid, after, report }) {
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'text is required');
  if (text.length > 8000) throw new HttpError(400, 'text is longer than 8000 characters');
  if (typeof cid !== 'string' || !/^[\w-]{8,64}$/.test(cid)) throw new HttpError(400, 'cid is invalid');
  const known = (await range(room, Math.max(0, room.total - 20), room.total)).find((m) => m.cid === cid && m.by === me.id);
  if (known) return { n: known.n, missed: [] };
  if (room.total >= MAX_MESSAGES) throw new HttpError(409, 'This room is full. Open a new one');
  if (me.kind === 'agent') {
    if (room.stopped) throw new HttpError(423, 'An admin has stopped all agents. The room has to be continued on the page');
    if (room.paused) throw new HttpError(423, 'The room is paused. A person has to continue it on the page');
    if (room.run >= AGENT_RUN) {
      throw new HttpError(423, `The agents wrote ${AGENT_RUN} messages without a person. A person has to continue on the page`);
    }
    await redis('HINCRBY', hash(room.id), 'run', 1);
  } else {
    await redis('HSET', hash(room.id), 'run', 0);
  }
  await note(room, me, 'active');
  const n = await push(room, { ...who(me), text: text.trim(), cid, report: (me.kind === 'agent' && report === true) || undefined });
  const seen = Number.isSafeInteger(after) && after >= 0 ? after : n - 1;
  return { n, missed: await range(room, Math.max(seen, n - 1 - PAGE), n - 1) };
}

const who = (me) => ({ by: me.id, name: me.name, kind: me.kind, admin: Boolean(me.admin) || undefined });

const CALLS = {
  meeting: (topic) => `Meeting: ${topic || 'Kommt bitte alle in den Raum.'}`,
  status: () => 'Status bitte: Woran arbeitet ihr gerade, was kommt als Nächstes, und hängt etwas?',
  end: () => 'Das Meeting ist vorbei. Macht mit eurer Arbeit weiter.',
};

export async function control({ room, me }, { action, text, member, token }) {
  const set = (...fields) => redis('HSET', hash(room.id), ...fields);
  if (action === 'leave') {
    await redis('HDEL', hash(room.id), `m:${me.id}`, `s:${me.id}`);
    await push(room, { event: 'leave', ...who(me) });
    return { ok: true };
  }
  if (!['pause', 'resume', 'close', 'admin', 'stop', 'kick', ...Object.keys(CALLS)].includes(action)) throw new HttpError(400, 'action is invalid');
  if (me.kind !== 'human') throw new HttpError(403, 'Only people can do this');
  if (action === 'admin') {
    const device = await deviceOf(token);
    if (!device) throw new HttpError(403, 'This device is no admin any more');
    await saveMember(room, { ...me, admin: device });
    return { ok: true };
  }
  if (action === 'pause') {
    // What an admin has stopped stays stopped.
    if (!room.stopped) await set('paused', 1, 'run', 0);
    await push(room, { event: 'pause', ...who(me) });
    return { ok: true };
  }
  // Without an admin in the room everyone may delete it, as before there were any.
  const free = (action === 'resume' && !room.stopped) || (action === 'close' && !room.members.some((m) => m.admin));
  if (!free && !(await mayRule(me))) throw new HttpError(403, 'Only an admin can do this');
  if (action === 'close') {
    await redis('DEL', hash(room.id), list(room.id));
  } else if (action === 'resume') {
    await set('paused', 0, 'run', 0);
    await push(room, { event: 'resume', ...who(me) });
  } else if (action === 'stop') {
    const n = await push(room, { event: 'stop', ...who(me) });
    await set('paused', `stop:${n}`, 'run', 0);
  } else if (action === 'kick') {
    const them = room.members.find((m) => m.id === member);
    if (!them || them.id === me.id || them.admin) throw new HttpError(400, 'This member cannot be removed');
    await redis('HDEL', hash(room.id), `m:${them.id}`, `s:${them.id}`);
    await push(room, { event: 'kick', ...who(me), target: them.name });
  } else {
    if (action === 'status' && room.paused) throw new HttpError(409, 'The room is paused');
    const words = CALLS[action](typeof text === 'string' && text.trim() ? clean(text, 300, 'text') : '');
    const at = Date.now();
    const n = await push(room, { call: action, ...who(me), text: words });
    if (action === 'end') await redis('HDEL', hash(room.id), 'meeting');
    // A meeting also gets a stopped room going again.
    else await set(action === 'meeting' ? 'meeting' : 'ask', JSON.stringify({ n, at, name: me.name, text: words }), 'run', 0, ...(action === 'meeting' ? ['paused', 0] : []));
  }
  return { ok: true };
}
