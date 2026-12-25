import { route } from '../lib/http.js';
import { redis } from '../lib/redis.js';

export const GET = route(['claude', 'phone'], async () => {
  const [phone, push] = await Promise.all([redis('GET', 'cc:phone'), redis('GET', 'cc:push')]);
  const device = phone && JSON.parse(phone);
  return {
    paired: Boolean(device),
    device: device ? { name: device.name, pairedAt: device.pairedAt } : null,
    push: Boolean(push),
  };
});
