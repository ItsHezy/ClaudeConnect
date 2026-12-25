import { ring } from './bell.js';
import { chatId } from './chats.js';
import { HttpError } from './http.js';
import { redis } from './redis.js';

// Live view: what a session does, as a list of events the PC reads from its transcript.
//   cc:l:<chat>   the newest events, oldest first. Gone after 3 days without news.
//   cc:index      <chat>|live   "1" while the user has the live view switched on
//                 <chat>|ln     number of the newest event
//                 <chat>|lb     number of events before the first one in the list
//                 Both are equal while nothing is stored. Then the PC sends the last part of the chat again.
//                 <chat>|watch  when the app last looked, so the PC knows when to hurry
// Every event carries its number `n`, so repeated uploads and cut lists cannot mix anything up.
const INDEX = 'cc:index';
const KEEP_SECONDS = 3 * 24 * 3600;
const KEEP_EVENTS = 400;
const PAGE = 250;
const key = (chat) => `cc:l:${chat}`;

export async function setLive(chat, on) {
  if (on) await redis('HSET', INDEX, `${chat}|live`, 1, `${chat}|watch`, Date.now());
  else await redis('HDEL', INDEX, `${chat}|live`);
}

/** Stores new events of one chat. `ahead` is how many ms the PC's clock is fast. `known` is its entry in the index and is brought up to date. */
export async function addEvents(known, events, ahead = 0) {
  if (!Array.isArray(events) || events.length > 200) throw new HttpError(400, 'events is invalid');
  const chat = chatId(known.id);
  let { total, base } = known.live;
  const fresh = events.filter((e) => e?.n > total);
  if (!known.live.on || !fresh.length || !fresh.every((e, i) => e.n === total + 1 + i)) return;
  const length = Number(await redis('RPUSH', key(chat), ...fresh.map((e) => JSON.stringify({ ...e, at: e.at - ahead }))));
  const crossed = Math.floor(total / 50) !== Math.floor((total + fresh.length) / 50);
  total += fresh.length;
  const set = [`${chat}|ln`, total];
  if (length !== total - base) {
    // The old list has expired in the meantime.
    base = total - length;
    set.push(`${chat}|lb`, base);
  }
  if (length > KEEP_EVENTS * 2) {
    await redis('LTRIM', key(chat), -KEEP_EVENTS, -1);
    base = total - KEEP_EVENTS;
    set.push(`${chat}|lb`, base);
  }
  await redis('HSET', INDEX, ...set);
  Object.assign(known.live, { total, base });
  if (crossed || length === fresh.length) await redis('EXPIRE', key(chat), KEEP_SECONDS);
}

/** Events after number `after`, for the app. A first look gets the newest page. */
export async function eventsAfter(known, after) {
  const chat = known.id;
  const { on, total, base, watch } = known.live;
  if (!on) return [];
  if (Date.now() - watch > 40_000) {
    await redis('HSET', INDEX, `${chat}|watch`, Date.now());
    if (Date.now() - watch > 80_000) await ring('pc');
  }
  if (after >= total) return [];
  const from = Math.max(after, total - PAGE, base);
  const raw = await redis('LRANGE', key(chat), from - base, -1);
  if (!raw.length) {
    // Expired. The PC notices and fills it again.
    await redis('HSET', INDEX, `${chat}|lb`, total);
    return [];
  }
  const events = raw.map((r) => JSON.parse(r));
  // Caught in the middle of a cut: the next poll gets it right.
  return events.length && events[0].n !== from + 1 ? [] : events;
}
