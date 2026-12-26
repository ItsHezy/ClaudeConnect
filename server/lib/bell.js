import { randomBytes } from 'node:crypto';
import { HttpError } from './http.js';
import { redis } from './redis.js';

// Tells the phone or the PC at once that there is something new, so they need not ask every few seconds. Both listen straight at the
// database (pub/sub over server-sent events), because a function that waits would use up the plan. Their keys can do nothing but listen.
// Upstash does not keep them to one channel, so the channels have names nobody can guess, and a phone that gets removed loses its one.
// What rings only says "look" (or "echo", see below). Two things pass through whole, and nobody stores them: the text Claude is writing right
// now, and the browser of the PC while the phone shows it, pictures one way and taps and keys the other.
//   cc:bells   by role: the channel, the database user made for it and its key
const BELLS = 'cc:bells';
const KEEP_MS = 30_000;
let own = null;
/** On the PC itself both ends are at hand: `call(role, data)` tells them. */
export const useBell = (call) => (own = call);
const known = new Map(); // By role, so that ringing does not have to look it up each time.

async function stored(role) {
  const old = known.get(role);
  if (old && Date.now() - old.at < KEEP_MS) return old.bell;
  const raw = await redis('HGET', BELLS, role);
  const bell = raw ? JSON.parse(raw) : null;
  known.set(role, { at: Date.now(), bell });
  return bell;
}

/** Never throws: whoever misses it finds out with the next ordinary look. Tells whether it was called out. */
export async function ring(role, data = '1') {
  if (own) return own(role, data);
  try {
    const bell = await stored(role);
    if (!bell?.channel) return false;
    await redis('PUBLISH', bell.channel, data);
    return true;
  } catch {
    return false;
  }
}

/**
 * A line can die without either end hearing of it, and the database sends no sign of life. So whoever has heard nothing for a while asks
 * for this call. If it does not come although the answer says so, their line is dead.
 */
export const echo = (role) => ring(role, 'echo');

/** Where to listen, or null when this database cannot do it. Then the caller goes on asking. */
export async function bellFor(role) {
  if (own) return null;
  try {
    known.delete(role);
    let bell = await stored(role);
    if (!bell?.channel) {
      if (bell) await dropBell(role);
      const user = `cc-${role}-${randomBytes(6).toString('hex')}`;
      const channel = `cc:bell:${role}:${randomBytes(18).toString('hex')}`;
      const secret = await redis('ACL', 'GENTOKEN', user);
      await redis('ACL', 'SETUSER', user, 'on', `>${secret}`, 'resetchannels', `&${channel}`, '+subscribe');
      const mine = JSON.stringify({ user, channel, token: await redis('ACL', 'RESTTOKEN', user, secret) });
      // Someone else may have been faster.
      if (!(await redis('HSETNX', BELLS, role, mine))) await redis('ACL', 'DELUSER', user);
      known.delete(role);
      bell = await stored(role);
    }
    const base = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
    return { url: `${base}/subscribe/${bell.channel}`, token: bell.token };
  } catch (error) {
    console.error(`[connect] no bell (${error?.message})`);
    return null;
  }
}

/** A phone that is no longer paired must not hear anything. */
export async function dropBell(role) {
  if (own) return;
  const raw = await redis('HGET', BELLS, role);
  known.set(role, { at: Date.now(), bell: null });
  if (!raw) return;
  await redis('HDEL', BELLS, role);
  await redis('ACL', 'DELUSER', JSON.parse(raw).user).catch(() => {});
}

/**
 * Passes a sealed packet between phone and PC when they cannot reach each other directly. Only those two have the key, so this server cannot
 * read it, and it does not keep it. The answer says whether the other side is listening.
 */
export async function pass(role, wire) {
  if (typeof wire !== 'string' || !/^[\w-]+$/.test(wire)) throw new HttpError(400, 'wire is invalid');
  const bell = await stored(role);
  return { ok: Boolean(bell?.channel) && Number(await redis('PUBLISH', bell.channel, JSON.stringify({ wire }))) > 0 };
}

const LOOKER = /^[\w-]{8,40}$/;
/** A picture of the browser on the PC, or what is new in it. */
export async function showView(view) {
  if (!LOOKER.test(view?.v ?? '')) throw new HttpError(400, 'view is invalid');
  return { ok: await ring('phone', JSON.stringify({ view })) };
}

/** What the phone does in that browser. */
export async function touchView(look) {
  if (!LOOKER.test(look?.v ?? '')) throw new HttpError(400, 'look is invalid');
  return { ok: await ring('pc', JSON.stringify({ look })) };
}

/** Passes on what Claude is writing. `text` is all of it so far, empty when it is done. */
export async function say({ chat, text }) {
  if (typeof chat !== 'string' || !/^[\w-]{8,80}$/.test(chat) || typeof text !== 'string' || text.length > 9000) throw new HttpError(400, 'say is invalid');
  await ring('phone', JSON.stringify({ chat, text }));
  return { ok: true };
}
