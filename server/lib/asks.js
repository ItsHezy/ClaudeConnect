import { chatId } from './chats.js';
import { HttpError } from './http.js';
import { redis } from './redis.js';

// Permission prompts that are open on the PC. They live in the index, so polling them costs nothing extra.
//   <chat>|asks     JSON list, written by the PC. An answered or closed prompt leaves the list.
//   <chat>|a:<id>   "allow", "always" or "deny", written by the phone. The first answer counts. For a question with choices it is
//                   JSON instead: what was picked, by question.
const INDEX = 'cc:index';
const ID = /^[\w-]{16,64}$/;
const text = (value, max) => String(value ?? '').slice(0, max);

const question = (q) => ({
  question: text(q?.question, 1000), header: text(q?.header, 60), multi: Boolean(q?.multi),
  options: (Array.isArray(q?.options) ? q.options : []).slice(0, 8).map((o) => ({ label: text(o?.label, 200), text: text(o?.text, 500) })),
});

/** For the index: the open prompts of one chat with the answers given so far. */
export const asksOf = (fields) =>
  (fields.asks ? JSON.parse(fields.asks) : []).map((a) => ({ ...a, answer: fields[`a:${a.id}`] ?? null }));

/**
 * Replaces the open prompts of a chat. `known` is its entry in the index and is brought up to date.
 * Returns what the phone should hear about: prompts that are new, and announced ones that are gone.
 */
export async function setAsks(known, asks) {
  if (!Array.isArray(asks) || asks.length > 20) throw new HttpError(400, 'asks is invalid');
  const chat = chatId(known.id);
  const next = asks.map((a) => {
    if (!ID.test(a?.id)) throw new HttpError(400, 'ask is invalid');
    return {
      id: a.id, at: Number(a.at) || 0, tool: text(a.tool, 80), title: text(a.title, 400), body: text(a.body, 7000),
      lang: text(a.lang, 20), cut: Boolean(a.cut), notify: Boolean(a.notify),
      ...(a.kind === 'plan' && { kind: 'plan' }),
      ...(a.always && { always: text(a.always, 300) }), // What "always" would cover. Not every prompt offers it.
      ...(Array.isArray(a.questions) && { kind: 'question', questions: a.questions.slice(0, 4).map(question) }),
    };
  });
  const before = known.asks;
  const gone = before.filter((a) => !next.some((n) => n.id === a.id));
  if (next.length) await redis('HSET', INDEX, `${chat}|asks`, JSON.stringify(next));
  const drop = gone.map((a) => `${chat}|a:${a.id}`);
  if (!next.length) drop.push(`${chat}|asks`);
  if (drop.length) await redis('HDEL', INDEX, ...drop);
  known.asks = next.map((n) => ({ ...n, answer: before.find((a) => a.id === n.id)?.answer ?? null }));
  return {
    fresh: next.filter((n) => n.notify && !before.some((a) => a.id === n.id && a.notify)),
    // Whoever answered on the phone knows already.
    gone: gone.filter((a) => a.notify && !a.answer).map((a) => a.id),
  };
}

/** The phone decides. Returns the answer that counts. */
export async function answerAsk(known, id, allow, answers, always) {
  if (typeof id !== 'string' || !ID.test(id) || (answers === undefined && typeof allow !== 'boolean')) throw new HttpError(400, 'answer is invalid');
  const ask = known?.asks.find((a) => a.id === id);
  if (!ask) throw new HttpError(409, 'This was already answered on the PC');
  const field = `${known.id}|a:${id}`;
  // Only a question takes picked answers, and it takes no plain "allow".
  if ((answers !== undefined) !== (ask.kind === 'question' && allow !== false)) throw new HttpError(400, 'answer is invalid');
  const picked = answers && JSON.stringify(Object.fromEntries(ask.questions.map((q) => [q.question, text(answers[q.question], 2000)])));
  const wish = picked ?? (allow ? (always === true && ask.always ? 'always' : 'allow') : 'deny');
  return (await redis('HSETNX', INDEX, field, wish)) ? wish : redis('HGET', INDEX, field);
}
