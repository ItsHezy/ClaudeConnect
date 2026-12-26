import { forgetPhone, newToken, normalizeCode, sameHash, sha256 } from '../../lib/auth.js';
import { dropBell } from '../../lib/bell.js';
import { HttpError, readJson, route } from '../../lib/http.js';
import { publicKey } from '../../lib/push.js';
import { redis } from '../../lib/redis.js';

const MAX_TRIES = 10;
const wrong = () => new HttpError(403, 'That code is wrong or has expired');

export const POST = route(null, async (request) => {
  const body = await readJson(request);
  const expected = await redis('GET', 'cc:pair');
  if (!expected) throw wrong();

  const tries = Number(await redis('INCR', 'cc:pair:tries'));
  if (tries === 1) await redis('EXPIRE', 'cc:pair:tries', 600);
  if (tries > MAX_TRIES) {
    await redis('DEL', 'cc:pair');
    throw wrong();
  }
  if (!sameHash(sha256(normalizeCode(body.code)), expected)) throw wrong();
  // DEL returns 1 for exactly one caller, so a code pairs one phone only.
  if (Number(await redis('DEL', 'cc:pair')) !== 1) throw wrong();

  const token = newToken();
  const name = String(body.device ?? 'Android phone').slice(0, 60);
  await redis('DEL', 'cc:push');
  await redis('SET', 'cc:phone', JSON.stringify({ tokenHash: sha256(token), name, pairedAt: Date.now() }));
  forgetPhone();
  await dropBell('phone');
  return { token, vapid: publicKey() };
});
