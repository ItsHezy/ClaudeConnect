import { newCode, sha256 } from '../../lib/auth.js';
import { HttpError, route } from '../../lib/http.js';
import { redis } from '../../lib/redis.js';

const TTL = 600;

/** `hash`: the PC made the code itself and only tells what the first half of it hashes to. The second half is between phone and PC. */
export const POST = route(['claude'], async (request) => {
  const raw = await request.text();
  const hash = raw && JSON.parse(raw).hash;
  if (hash && !/^[\da-f]{64}$/.test(hash)) throw new HttpError(400, 'hash is invalid');
  const code = hash ? null : newCode();
  await redis('DEL', 'cc:pair:tries');
  await redis('SET', 'cc:pair', hash || sha256(code), 'EX', TTL);
  return { code, expiresIn: TTL };
});
