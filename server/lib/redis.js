// Minimal Upstash Redis REST client. One command per call. On the user's own PC the store there answers instead, see skill/text-me/home.mjs.

let own = null;
/** `run` takes a command as a list of strings. */
export const useStore = (run) => (own = run);

// These do no harm when they run twice, so a connection that breaks or hangs is no reason to give up.
const AGAIN = new Set(['GET', 'MGET', 'HGET', 'HGETALL', 'LRANGE', 'LLEN', 'EXISTS', 'HSET']);

export async function redis(...command) {
  if (own) return own(command.map(String));
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error('Redis is not configured');
  const ask = async (timeout) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(command.map(String)),
      signal: AbortSignal.timeout(timeout),
    });
    const body = await res.json().catch(() => ({}));
    // The database did not like the command itself. Another try would end the same way.
    if (body.error && res.status < 500) throw Object.assign(new Error(`Redis ${command[0]} failed (${res.status})`), { final: true });
    if (!res.ok || body.error) throw new Error(`Redis ${command[0]} failed (${res.status})`);
    return body.result;
  };
  if (!AGAIN.has(command[0])) return ask(8000);
  try {
    return await ask(3000);
  } catch (error) {
    if (error.final) throw error;
    return ask(5000);
  }
}
