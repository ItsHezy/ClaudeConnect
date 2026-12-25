import { ring } from '../lib/bell.js';
import { chatId, hide, raise } from '../lib/chats.js';
import { setLive } from '../lib/live.js';
import { HttpError, readJson, route } from '../lib/http.js';

/** Marks on one chat. `read` and `urgent` are message ids, `hidden` and `live` are booleans. */
export const POST = route(['claude', 'phone'], async (request, role) => {
  const body = await readJson(request);
  const chat = chatId(body.chat);
  if (body.read !== undefined) await raise(chat, role === 'claude' ? 'rc' : 'rp', body.read);
  if (body.urgent !== undefined || body.hidden !== undefined || body.live !== undefined) {
    if (role !== 'phone') throw new HttpError(403, 'Not allowed');
    // "Send now": texts up to this id must not wait until Claude is done.
    if (body.urgent !== undefined) await raise(chat, 'urgent', body.urgent);
    if (body.hidden !== undefined) await hide(chat, Boolean(body.hidden));
    if (body.live !== undefined) await setLive(chat, Boolean(body.live));
    if (body.urgent !== undefined || body.live) await ring('pc');
  } else if (role === 'claude') await ring('phone');
  return { ok: true };
});
