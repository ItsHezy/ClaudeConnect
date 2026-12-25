import { newCode, sha256 } from '../../lib/auth.js';
import { route } from '../../lib/http.js';
import { redis } from '../../lib/redis.js';

const TTL = 600;

export const POST = route(['claude'], async () => {
  const code = newCode();
  await redis('DEL', 'cc:pair:tries');
  await redis('SET', 'cc:pair', sha256(code), 'EX', TTL);
  return { code, expiresIn: TTL };
});
