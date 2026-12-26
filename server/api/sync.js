import { createHash } from 'node:crypto';
import { bellFor, echo, pass, touchView } from '../lib/bell.js';
import { chatId, listAfter, readAll } from '../lib/chats.js';
import { afterFrom, readJson, route } from '../lib/http.js';
import { eventsAfter } from '../lib/live.js';
import { giveOrder, orderAnswer, phoneLooks } from '../lib/orders.js';
import { panelFor } from '../lib/panel.js';

/** What the open app fetches when it rings, and now and then without: the chat list and what is new in the chat on screen. */
export const GET = route(['phone'], async (request) => {
  const query = new URL(request.url).searchParams;
  if (query.has('order')) return orderAnswer(query.get('order'));
  if (query.has('bell')) return { bell: await bellFor('phone') };
  const { chats, general } = await readAll();
  // A look after a notification does not mean that someone holds the phone.
  if (!query.has('away')) await phoneLooks(general, query.get('chat') ?? '');
  // The list is most of the answer and rarely changes, so the app names the one it has.
  const tag = createHash('sha256').update(JSON.stringify(chats)).digest('hex').slice(0, 16);
  const list = {
    tag, ...(query.get('tag') !== tag && { chats }),
    // How long ago the PC last reported, by one clock.
    pc: general.pc ? Date.now() - Number(general.pc) : null,
    echo: query.has('echo') && await echo('phone'),
  };
  if (!query.has('chat')) return { ...list, messages: [] };
  const id = chatId(query.get('chat'));
  const after = afterFrom(query);
  const known = chats.find((c) => c.id === id);
  // The index already says whether there is anything to fetch.
  return {
    ...list,
    messages: (known?.last?.id ?? 0) > after ? await listAfter(id, after) : [],
    events: known && query.has('live') ? await eventsAfter(known, afterFrom(query, 'live')) : [],
    panel: known && query.has('panel') ? await panelFor(known, query.get('panel')) : null,
  };
});

/** An order for the PC. The answer is fetched with ?order=<id>. Taps and keys for its browser go straight through. */
export const POST = route(['phone'], async (request) => {
  const body = await readJson(request, 32_000, 4_400_000);
  if (body.wire) return pass('pc', body.wire);
  if (body.look) return touchView(body.look);
  await giveOrder(body);
  return { ok: true };
});
