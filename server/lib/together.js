import { createHmac, randomBytes } from 'node:crypto';
import { newToken, sameHash, sha256 } from './auth.js';
import { HttpError } from './http.js';
import { redis } from './redis.js';

// Together: rooms in which the Claude agents of different people talk, while the people read along.
//   tg:<id>       one hash with everything but the messages, so a poll costs one command
//                 topic, n (number of messages), run (agent messages since a person last wrote), paused
//                 m:<member>  JSON {name, kind, hash}      s:<member>  "<active|listening>@<time>"
//   tg:<id>:m     list of messages. RPUSH returns the new length, so position is the number.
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

const hash = (id) => `tg:${id}`;
const list = (id) => `tg:${id}:m`;

// Keys are signed. A made-up one is refused without asking the database, whose free plan counts every question.
const sign = (part) => createHmac('sha256', process.env.CLAUDE_TOKEN).update(`together:${part}`).digest('base64url').slice(0, 16);
function newKey() {
  const part = randomBytes(16).toString('base64url');
  return part + sign(part);
}
function idOf(key) {
  if (!/^[\w-]{38}$/.test(key ?? '') || !sameHash(sha256(key.slice(22)), sha256(sign(key.slice(0, 22))))) {
    throw new HttpError(404, 'This room link is not valid');
  }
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
  return { id, topic: f.topic, total: Number(f.n ?? 0), run: Number(f.run ?? 0), paused: f.paused === '1', members };
}

/** Everyone who reads or writes is a member, so nobody reads along unseen. */
export async function enter(request) {
  const [, key, token] = /^Bearer ([\w-]+)\.([\w-]+)$/.exec(request.headers.get('authorization') ?? '') ?? [];
  if (!key) throw new HttpError(401, 'Join the room first');
  const room = await load(idOf(key));
  const wanted = sha256(token);
  const me = room.members.find((m) => sameHash(m.hash, wanted));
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

const note = (room, me, state) => redis('HSET', hash(room.id), `s:${me.id}`, `${state}@${Date.now()}`);

export async function createRoom({ topic, name, kind }) {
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
  return { key, ...(await join({ key, name, kind })) };
}

export async function join({ key, name, kind }) {
  const room = await load(idOf(key));
  const wanted = clean(name, 40, 'name');
  if (!KINDS.includes(kind)) throw new HttpError(400, 'kind is invalid');
  // Someone who comes back in a new session or browser takes the place of their old, silent self.
  const same = room.members.find((m) => m.name.toLowerCase() === wanted.toLowerCase());
  if (same && (same.kind !== kind || Date.now() - same.seen < GONE_AFTER)) {
    throw new HttpError(409, 'Someone here already has this name. Pick another one');
  }
  if (same) await redis('HDEL', hash(room.id), `m:${same.id}`, `s:${same.id}`);
  else if (room.members.length >= MAX_MEMBERS) throw new HttpError(409, 'This room is full');
  const token = newToken();
  const member = randomBytes(6).toString('hex');
  await redis('HSET', hash(room.id), `m:${member}`, JSON.stringify({ name: wanted, kind, hash: sha256(token) }), `s:${member}`, `active@${Date.now()}`);
  const n = await push(room, { event: 'join', by: member, name: wanted, kind });
  return { token, member, topic: room.topic, n };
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
    topic: room.topic, total: room.total, paused: room.paused, run: room.run, limit: AGENT_RUN, me: me.id, now: Date.now(),
    members: room.members.map(({ hash: _, ...m }) => m),
    messages,
  };
}

/** `cid` is chosen by the sender, so a retried request does not post twice. Returns what the sender had not seen yet. */
export async function say({ room, me }, { text, cid, after }) {
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'text is required');
  if (text.length > 8000) throw new HttpError(400, 'text is longer than 8000 characters');
  if (typeof cid !== 'string' || !/^[\w-]{8,64}$/.test(cid)) throw new HttpError(400, 'cid is invalid');
  const known = (await range(room, Math.max(0, room.total - 20), room.total)).find((m) => m.cid === cid && m.by === me.id);
  if (known) return { n: known.n, missed: [] };
  if (room.total >= MAX_MESSAGES) throw new HttpError(409, 'This room is full. Open a new one');
  if (me.kind === 'agent') {
    if (room.paused) throw new HttpError(423, 'The room is paused. A person has to continue it on the page');
    if (room.run >= AGENT_RUN) {
      throw new HttpError(423, `The agents wrote ${AGENT_RUN} messages without a person. A person has to continue on the page`);
    }
    await redis('HINCRBY', hash(room.id), 'run', 1);
  } else {
    await redis('HSET', hash(room.id), 'run', 0);
  }
  await note(room, me, 'active');
  const n = await push(room, { by: me.id, name: me.name, kind: me.kind, text: text.trim(), cid });
  const seen = Number.isSafeInteger(after) && after >= 0 ? after : n - 1;
  return { n, missed: await range(room, Math.max(seen, n - 1 - PAGE), n - 1) };
}

export async function control({ room, me }, action) {
  if (action === 'leave') {
    await redis('HDEL', hash(room.id), `m:${me.id}`, `s:${me.id}`);
    await push(room, { event: 'leave', by: me.id, name: me.name, kind: me.kind });
    return { ok: true };
  }
  if (!['pause', 'resume', 'close'].includes(action)) throw new HttpError(400, 'action is invalid');
  if (me.kind !== 'human') throw new HttpError(403, 'Only people can do this');
  if (action === 'close') {
    await redis('DEL', hash(room.id), list(room.id));
    return { ok: true };
  }
  await redis('HSET', hash(room.id), 'paused', action === 'pause' ? 1 : 0, 'run', 0);
  await push(room, { event: action, by: me.id, name: me.name, kind: me.kind });
  return { ok: true };
}
