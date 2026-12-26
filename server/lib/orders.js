import { ring } from './bell.js';
import { HttpError } from './http.js';
import { redis } from './redis.js';

// What the phone wants the PC to do, such as opening a chat or changing its model. The PC decides what it allows.
//   cc:index    ~|do:<id>    the order as JSON, until the PC has answered it. In the index, so polling costs nothing extra.
//               ~|phone      when the app last looked, so the PC knows when to hurry
//               ~|open       the chat it shows, so the PC can get it ready
//               ~|pc         when the PC last reported, so the phone knows whether it is there
//   cc:r:<id>   the PC's answer, for a few minutes
//   cc:t:<id>   the PC has the order
const INDEX = 'cc:index';
const ID = /^[\w-]{16,64}$/;
const KINDS = ['new', 'set', 'stop', 'rename', 'archive', 'about', 'folders', 'mkdir', 'files', 'file', 'part', 'usage', 'context', 'agent', 'output', 'health', 'search', 'prefs', 'btw'];
const LONGEST = { btw: 30_000 }; // A side question brings along what was said before it.
const WAITS_MS = 120_000; // An order the PC did not get by then must not run later out of the blue.
const ANSWER_SECONDS = 300;

export const orderId = (id) => {
  if (typeof id !== 'string' || !ID.test(id)) throw new HttpError(400, 'order id is invalid');
  return id;
};

export async function giveOrder({ id, kind, ...args }) {
  orderId(id);
  // The phone has stopped waiting for this one.
  if (kind === 'drop') return void (await redis('HDEL', INDEX, `~|do:${id}`));
  if (!KINDS.includes(kind)) throw new HttpError(400, 'order is unknown');
  const order = JSON.stringify({ ...args, id, kind, at: Date.now() });
  if (order.length > (LONGEST[kind] ?? 4000)) throw new HttpError(413, 'order is too long');
  const fields = [`~|do:${id}`, order];
  if (kind === 'new') {
    if (!/^pocket_[\w-]{36}$/.test(args.chat ?? '')) throw new HttpError(400, 'chat is invalid');
    // On the list at once, so the first text can follow right away.
    const meta = { title: String(args.title || 'Neuer Chat').slice(0, 120), project: String(args.project ?? '').slice(0, 60), at: Date.now(), starred: false };
    fields.push(`${args.chat}|meta`, JSON.stringify(meta));
  }
  await redis('HSET', INDEX, ...fields);
  await ring('pc');
}

/** For the PC: open orders, oldest first. Expired ones leave the index. */
export async function openOrders(fields) {
  const orders = Object.entries(fields).filter(([k]) => k.startsWith('do:')).map(([, v]) => JSON.parse(v));
  const late = orders.filter((o) => Date.now() - o.at > WAITS_MS);
  if (late.length) await redis('HDEL', INDEX, ...late.map((o) => `~|do:${o.id}`));
  const open = orders.filter((o) => !late.includes(o)).sort((a, b) => a.at - b.at);
  // Not in the index: the answer may come at the same moment, and the order must not come back.
  await Promise.all(open.map((o) => redis('SET', `cc:t:${o.id}`, 1, 'EX', ANSWER_SECONDS)));
  return open;
}

export async function answerOrder({ id, ok, result, error }) {
  orderId(id);
  const answer = JSON.stringify({ ok: Boolean(ok), ...(ok ? { result: result ?? {} } : { error: String(error ?? 'Das hat nicht geklappt').slice(0, 500) }) });
  if (answer.length > 200_000) throw new HttpError(413, 'answer is too long');
  await redis('SET', `cc:r:${id}`, answer, 'EX', ANSWER_SECONDS);
  await redis('HDEL', INDEX, `~|do:${id}`);
}

/** `taken`: the PC has it and is on it. */
export async function orderAnswer(id) {
  const [raw, taken] = await redis('MGET', `cc:r:${orderId(id)}`, `cc:t:${id}`);
  return raw ? { done: true, ...JSON.parse(raw) } : { done: false, taken: Boolean(taken) };
}

/** While someone looks, the phone should soon know when the PC is gone. Otherwise `report` is enough. */
export async function pcLooks(fields) {
  const now = Date.now();
  if (now - Number(fields.phone ?? 0) < 90_000 && now - Number(fields.pc ?? 0) > 8000) await redis('HSET', INDEX, '~|pc', now);
}

/** The app says that it is open and what it shows. The time is written rarely, because it only has to be roughly right. */
export async function phoneLooks(fields, chat = '') {
  const since = Date.now() - Number(fields.phone ?? 0);
  const moved = (fields.open ?? '') !== chat;
  if (since < 25_000 && !moved) return;
  await redis('HSET', INDEX, '~|phone', Date.now(), '~|open', chat);
  if (since > 60_000 || moved) await ring('pc');
}
