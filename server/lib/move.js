import { HttpError } from './http.js';
import { redis } from './redis.js';

// The chats move from here to the user's own PC. It reads what is stored key by key, and clears it here once it has everything.
// What the way in between still needs stays: which phone is paired, and the channels.
const STAYS = /^cc:(phone|bells|pair(:tries)?)$/;
const READ = { string: (k) => redis('GET', k), hash: (k) => redis('HGETALL', k), list: (k) => redis('LRANGE', k, 0, -1) };
const mine = async () => (await redis('KEYS', 'cc:*')).filter((k) => !STAYS.test(k));

export async function move({ list, key, clear }) {
  if (list) return { keys: await mine() };
  if (clear) {
    const keys = await mine();
    for (let i = 0; i < keys.length; i += 100) await redis('DEL', ...keys.slice(i, i + 100));
    return { gone: keys.length };
  }
  if (typeof key !== 'string' || !key.startsWith('cc:') || STAYS.test(key)) throw new HttpError(400, 'key is invalid');
  const kind = await redis('TYPE', key);
  if (!READ[kind]) return { kind: 'none' };
  return { kind, value: await READ[kind](key), ttl: Number(await redis('TTL', key)) };
}
