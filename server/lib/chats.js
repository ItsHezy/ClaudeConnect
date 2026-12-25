import { asksOf } from './asks.js';
import { fileInfo, fileLabel } from './files.js';
import { HttpError } from './http.js';
import { redis } from './redis.js';

// Every Claude Code session is one chat.
//   cc:m:<chat>   list of messages. RPUSH returns the new length, so position is the id:
//                 ids are gapless and assigned atomically.
//   cc:index      one hash with everything the chat list needs, so a poll costs one command.
//                 Fields are "<chat>|<name>". Each field has one writer, so nothing gets lost.
const INDEX = 'cc:index';
const PAGE = 200;
const AWAY_AFTER = 150_000;
// 'ready': closed on the PC, but a text opens it.
export const STATES = ['busy', 'idle', 'ready', 'away'];

const list = (chat) => `cc:m:${chat}`;
const parse = (raw, id) => ({ id, ...JSON.parse(raw) });

export function chatId(value) {
  if (typeof value !== 'string' || !/^[\w-]{8,80}$/.test(value)) throw new HttpError(400, 'chat is invalid');
  return value;
}

/** The chats, and what belongs to no chat (see orders.js). */
export async function readAll() {
  const flat = (await redis('HGETALL', INDEX)) ?? [];
  const chats = new Map();
  for (let i = 0; i < flat.length; i += 2) {
    const [id, name] = flat[i].split('|');
    if (!chats.has(id)) chats.set(id, {});
    chats.get(id)[name] = flat[i + 1];
  }
  const list = [...chats].filter(([id, f]) => id !== '~' && f.meta).map(([id, f]) => {
    const [reported, at] = (f.state ?? 'away@0').split('@');
    const state = Date.now() - Number(at) < AWAY_AFTER ? reported : 'away';
    return {
      id,
      ...JSON.parse(f.meta),
      state,
      last: f.last ? JSON.parse(f.last) : null,
      readClaude: Number(f.rc ?? 0),
      readPhone: Number(f.rp ?? 0),
      urgent: Number(f.urgent ?? 0),
      live: { on: f.live === '1', total: Number(f.ln ?? 0), base: Number(f.lb ?? 0), watch: Number(f.watch ?? 0) },
      panel: { watch: Number(f.pw ?? 0), hash: f.ph ?? '' },
      info: f.info ? JSON.parse(f.info) : null,
      // A closed session has no open prompts, even if it could not say so.
      asks: state === 'away' ? [] : asksOf(f),
      hidden: f.hidden !== undefined && Number(f.hidden) >= (f.lastClaude ? Number(f.lastClaude) : 0),
    };
  });
  return { chats: list, general: chats.get('~') ?? {} };
}
export const readIndex = async () => (await readAll()).chats;

/** The PC reports what its sessions do and, when it changed, the full list of chats. */
export async function report({ states = {}, chats, info = {} }) {
  const set = [];
  for (const [id, state] of Object.entries(states)) {
    if (!STATES.includes(state)) throw new HttpError(400, 'state is invalid');
    set.push(`${chatId(id)}|state`, `${state}@${Date.now()}`);
  }
  if (set.length) set.push('~|pc', Date.now());
  // Folder, model, effort, permission mode and how full a chat is.
  for (const [id, value] of Object.entries(info)) {
    const json = JSON.stringify(value);
    if (json.length > 2000) throw new HttpError(400, 'info is invalid');
    set.push(`${chatId(id)}|info`, json);
  }
  if (chats !== undefined) {
    if (!Array.isArray(chats) || chats.length > 60) throw new HttpError(400, 'chats is invalid');
    const text = (value, max) => String(value ?? '').slice(0, max);
    for (const c of chats) {
      const meta = { title: text(c.title, 120), project: text(c.project, 60), at: Number(c.at) || 0, starred: Boolean(c.starred) };
      set.push(`${chatId(c.id)}|meta`, JSON.stringify(meta));
    }
    // Archived chats leave the list. Their messages stay. One the phone has just opened may not have reached the PC yet.
    const keep = new Set(chats.map((c) => c.id));
    const gone = (await readIndex()).filter((c) => !keep.has(c.id) && !(c.id.startsWith('pocket_') && Date.now() - c.at < 120_000)).map((c) => `${c.id}|meta`);
    if (gone.length) await redis('HDEL', INDEX, ...gone);
  }
  if (set.length) await redis('HSET', INDEX, ...set);
}

export const listAfter = async (chat, after) =>
  (await redis('LRANGE', list(chat), after, after + PAGE - 1)).map((raw, i) => parse(raw, after + i + 1));

export const count = (chat) => redis('LLEN', list(chat)).then(Number);

/** `cid` is chosen by the sender, so a retried request does not post twice. */
export async function append(chat, from, { text = '', cid, file }) {
  if (typeof text !== 'string' || (!text.trim() && !file)) throw new HttpError(400, 'text is required');
  if (text.length > 8000) throw new HttpError(400, 'text is longer than 8000 characters');
  if (typeof cid !== 'string' || !/^[\w-]{8,64}$/.test(cid)) throw new HttpError(400, 'cid is invalid');

  const start = Math.max(0, (await count(chat)) - 50);
  const recent = await redis('LRANGE', list(chat), start, -1);
  const known = recent.findIndex((raw) => {
    const m = JSON.parse(raw);
    return m.cid === cid && m.from === from;
  });
  if (known >= 0) return { message: parse(recent[known], start + known + 1), duplicate: true };

  const stored = { from, text: text.trim(), at: Date.now(), cid, file: await fileInfo(file, from) };
  const id = Number(await redis('RPUSH', list(chat), JSON.stringify(stored)));
  const short = stored.text || fileLabel(stored.file);
  const preview = JSON.stringify({ id, from, text: [...short].slice(0, 120).join(''), at: stored.at });
  const fields = [`${chat}|last`, preview];
  if (from === 'claude') fields.push(`${chat}|lastClaude`, id);
  await redis('HSET', INDEX, ...fields);
  return { message: { id, ...stored }, duplicate: false };
}

/** Raises a stored message id. It never moves backwards or past the last message. */
export async function raise(chat, field, id) {
  if (!Number.isSafeInteger(id) || id < 0) throw new HttpError(400, 'id is invalid');
  const next = Math.min(id, await count(chat));
  const current = Number((await redis('HGET', INDEX, `${chat}|${field}`)) ?? 0);
  if (next > current) await redis('HSET', INDEX, `${chat}|${field}`, next);
}

/** A hidden chat comes back when Claude writes in it again. */
export async function hide(chat, hidden) {
  if (hidden) await redis('HSET', INDEX, `${chat}|hidden`, await count(chat));
  else await redis('HDEL', INDEX, `${chat}|hidden`);
}
