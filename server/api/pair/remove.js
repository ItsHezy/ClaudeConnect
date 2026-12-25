import { forgetPhone } from '../../lib/auth.js';
import { dropBell } from '../../lib/bell.js';
import { route } from '../../lib/http.js';
import { redis } from '../../lib/redis.js';

// Either side can cut the phone off: from the app, or from the PC if the phone is lost.
export const POST = route(['claude', 'phone'], async () => {
  await redis('DEL', 'cc:phone', 'cc:push');
  forgetPhone();
  await dropBell('phone');
  return { ok: true };
});
