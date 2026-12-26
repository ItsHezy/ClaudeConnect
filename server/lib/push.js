import { redis } from './redis.js';
import { sendNotification } from './webpush.js';

let own = null;
/** Keys that are not in the environment. */
export const useKeys = (keys) => (own = keys);
export const publicKey = () => own?.publicKey ?? process.env.VAPID_PUBLIC_KEY;

// The app always registers with Google's push service, so nothing else is accepted.
export const isPushEndpoint = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.host === 'fcm.googleapis.com';
  } catch {
    return false;
  }
};

/** Cuts text so the encrypted push stays below the 4 KB limit. The app syncs the rest. */
export function clip(text, maxBytes = 2400) {
  let bytes = 0;
  let out = '';
  for (const char of text) {
    bytes += Buffer.byteLength(JSON.stringify(char)) - 2;
    if (bytes > maxBytes) return `${out}…`;
    out += char;
  }
  return out;
}

const WEEK = 7 * 24 * 3600;

/** Returns 'sent', 'no-device' or 'failed'. Never throws: the message is already stored. */
export const pushToPhone = (message, send) =>
  push({
    chat: message.chat,
    title: clip(message.title, 200),
    id: message.id,
    at: message.at,
    text: clip(message.text, 2200),
  }, {}, send);

// Apps before 1.5.0 expect a message. Id 0 with no text makes them do nothing but sync.
const NO_MESSAGE = { id: 0, at: 0, text: '' };

/** A permission prompt opened in a turn that the user started from the phone. */
export const pushAsk = (chat, ask) =>
  push({
    ...NO_MESSAGE, chat: chat.id, title: clip(chat.title, 200),
    ask: { id: ask.id, kind: ask.kind, at: ask.at, tool: ask.tool, title: clip(ask.title, 300), body: clip(ask.body, 1500) },
  }, { TTL: 3600 });

/** These prompts were answered on the PC, so their notifications can go. */
export const pushGone = (chat, ids) => push({ ...NO_MESSAGE, chat: chat.id, title: '', gone: ids }, { TTL: 3600, urgency: 'normal' });

/** The PC was off and is back, or can now be reached at other addresses. Without a word to the user, the app sends what waited for it. */
export const pushBack = (doors) => push({ back: true, ...(doors && { doors, at: Date.now() }) }, { TTL: doors ? WEEK : 3600, urgency: 'high' });

async function push(payload, options, send = sendNotification) {
  try {
    const raw = await redis('GET', 'cc:push');
    if (!raw) return 'no-device';
    const { endpoint, p256dh, auth } = JSON.parse(raw);
    try {
      await send(
        { endpoint, keys: { p256dh, auth } },
        JSON.stringify(payload),
        {
          TTL: WEEK,
          urgency: 'high',
          ...options,
          timeout: 8000,
          vapidDetails: {
            subject: process.env.VAPID_SUBJECT || 'mailto:connect@example.com',
            publicKey: publicKey(),
            privateKey: own?.privateKey ?? process.env.VAPID_PRIVATE_KEY,
          },
        },
      );
      return 'sent';
    } catch (error) {
      console.error(`[connect] push failed (${error?.statusCode ?? error?.message})`);
      if (error?.statusCode === 404 || error?.statusCode === 410) await redis('DEL', 'cc:push');
      return 'failed';
    }
  } catch (error) {
    console.error(`[connect] push lookup failed (${error?.message})`);
    return 'failed';
  }
}
