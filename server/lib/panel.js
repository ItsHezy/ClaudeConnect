import { ring } from './bell.js';
import { chatId } from './chats.js';
import { HttpError } from './http.js';
import { redis } from './redis.js';

// The side panel of a chat: plan, changed files, settings, commands. The PC makes it only while the app shows it.
//   cc:p:<chat>   the newest one as JSON, gone after an hour
//   cc:index      <chat>|pw   when the app last looked
//                 <chat>|ph   which one is stored, so an unchanged one costs nothing
const INDEX = 'cc:index';
const KEEP_SECONDS = 3600;
const key = (chat) => `cc:p:${chat}`;

export async function savePanel(known, hash, panel) {
  if (typeof hash !== 'string' || !/^\w{8,64}$/.test(hash)) throw new HttpError(400, 'hash is invalid');
  if (!panel || typeof panel !== 'object') throw new HttpError(400, 'panel is invalid');
  const chat = chatId(known.id);
  await redis('SET', key(chat), JSON.stringify(panel), 'EX', KEEP_SECONDS);
  await redis('HSET', INDEX, `${chat}|ph`, hash);
  known.panel.hash = hash;
}

/** What the app does not have yet. `has` is the hash of the one it shows. */
export async function panelFor(known, has) {
  const { watch, hash } = known.panel;
  if (Date.now() - watch > 20_000) {
    await redis('HSET', INDEX, `${known.id}|pw`, Date.now());
    if (Date.now() - watch > 50_000) await ring('pc');
  }
  if (!hash || hash === has) return null;
  const raw = await redis('GET', key(known.id));
  // Expired: the PC sends it again once the note about it is gone.
  if (!raw) await redis('HDEL', INDEX, `${known.id}|ph`);
  return raw ? { hash, ...JSON.parse(raw) } : null;
}
