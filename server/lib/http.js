import { roleOf } from './auth.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const json = (body, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

const WIRE = '{"wire":"'; // How a sealed packet between phone and PC starts, see `pass` in bell.js.

/** `sealed`: how long such a packet may be, where it is allowed at all. */
export async function readJson(request, max = 32_000, sealed = max) {
  const raw = await request.text();
  if (raw.length > (raw.startsWith(WIRE) ? sealed : max)) throw new HttpError(413, 'Body too large');
  try {
    const body = JSON.parse(raw);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw new HttpError(400, 'Expected a JSON object');
}

/** The last message or event the caller already has. */
export function afterFrom(query, name = 'after') {
  const after = Number(query.get(name) ?? 0);
  if (!Number.isSafeInteger(after) || after < 0) throw new HttpError(400, `${name} is invalid`);
  return after;
}

/** Wraps a handler with auth and error handling. `roles` null means public. */
export const route = (roles, handler) => async (request) => {
  try {
    const role = roles && (await roleOf(request));
    if (roles && !role) throw new HttpError(401, 'Not authorized');
    if (roles && !roles.includes(role)) throw new HttpError(403, 'Not allowed');
    const result = await handler(request, role);
    return result instanceof Response ? result : json(result);
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    console.error(`[connect] ${error?.message ?? error}`);
    return json({ error: 'Server error' }, 500);
  }
};
