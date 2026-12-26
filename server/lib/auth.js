import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { redis } from './redis.js';

// No 0/O, 1/I/L, so a code is easy to read off one screen and type on another.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const newCode = () =>
  Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
export const normalizeCode = (code) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export const sameHash = (a, b) =>
  a?.length === b?.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// The app asks every few seconds, so its token is remembered for a moment. Unpairing clears it here
// at once and on any other running instance within this time.
const REMEMBER_MS = 30_000;
let remembered = { hash: null, until: 0 };
export const forgetPhone = () => {
  remembered = { hash: null, until: 0 };
};

/** Requests whose sender is known already, because they did not come through the web: by request, who it is. */
export const known = new WeakMap();

/** Returns 'claude', 'phone' or null. */
export async function roleOf(request) {
  if (known.has(request)) return known.get(request);
  const token = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) return null;
  const hash = sha256(token);
  const claude = process.env.CLAUDE_TOKEN;
  if (claude && claude.length >= 32 && sameHash(hash, sha256(claude))) return 'claude';
  if (Date.now() < remembered.until && sameHash(hash, remembered.hash)) return 'phone';
  const phone = await redis('GET', 'cc:phone');
  if (!phone || !sameHash(hash, JSON.parse(phone).tokenHash)) return null;
  remembered = { hash, until: Date.now() + REMEMBER_MS };
  return 'phone';
}
