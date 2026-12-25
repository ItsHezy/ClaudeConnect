import { HttpError, readJson, route } from '../lib/http.js';
import { isPushEndpoint } from '../lib/push.js';
import { redis } from '../lib/redis.js';

const isKey = (value) => typeof value === 'string' && /^[\w-]{16,120}=*$/.test(value);

export const POST = route(['phone'], async (request) => {
  const { endpoint, p256dh, auth } = await readJson(request);
  if (!isPushEndpoint(endpoint)) throw new HttpError(400, 'endpoint is not allowed');
  if (!isKey(p256dh) || !isKey(auth)) throw new HttpError(400, 'keys are invalid');
  await redis('SET', 'cc:push', JSON.stringify({ endpoint, p256dh, auth }));
  return { ok: true };
});
