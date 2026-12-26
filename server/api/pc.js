import { setAsks } from '../lib/asks.js';
import { bellFor, echo, pass, ring, say, showView } from '../lib/bell.js';
import { readAll, report } from '../lib/chats.js';
import { HttpError, readJson, route } from '../lib/http.js';
import { addEvents } from '../lib/live.js';
import { answerOrder, openOrders, pcLooks } from '../lib/orders.js';
import { move } from '../lib/move.js';
import { savePanel } from '../lib/panel.js';
import { pushAsk, pushGone } from '../lib/push.js';

const listOf = (value, name) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 60) throw new HttpError(400, `${name} is invalid`);
  return value;
};

/** One call for all sessions on the PC: they report in, add to live views and get the index back. */
export const POST = route(['claude'], async (request) => {
  const body = await readJson(request, 1_500_000, 4_400_000);
  if (body.wire) return pass('phone', body.wire);
  if (body.hello) return { ok: await echo('pc') };
  if (body.move) return move(body.move);
  if (body.say) return say(body.say);
  if (body.view) return showView(body.view);
  if (body.bell) return { bell: await bellFor('pc') };
  for (const done of listOf(body.done, 'done')) await answerOrder(done);
  await report(body);
  const { chats, general } = await readAll();
  const find = (id) => chats.find((c) => c.id === id);
  for (const { chat, asks } of listOf(body.asks, 'asks')) {
    const known = find(chat);
    if (!known) continue;
    const { fresh, gone } = await setAsks(known, asks);
    await Promise.all([...fresh.map((ask) => pushAsk(known, ask)), ...(gone.length ? [pushGone(known, gone)] : [])]);
  }
  // Messages carry the server's time. Events are moved to it, because the PC's clock may be off.
  const ahead = Number.isFinite(body.now) ? body.now - Date.now() : 0;
  for (const { chat, events } of listOf(body.live, 'live')) {
    const known = find(chat);
    if (known) await addEvents(known, events, ahead);
  }
  for (const { chat, hash, panel } of listOf(body.panels, 'panels')) {
    const known = find(chat);
    if (known) await savePanel(known, hash, panel);
  }
  const phoneAt = Number(general.phone ?? 0);
  // `still`: the PC only says that it is there and nothing has changed.
  const news = (body.states && !body.still) || ['done', 'asks', 'live', 'panels', 'chats', 'info'].some((k) => body[k]);
  if (news && Date.now() - phoneAt < 90_000) await ring('phone');
  const [todo, called] = await Promise.all([openOrders(general), body.echo ? echo('pc') : false, pcLooks(general)]);
  return { chats, todo, phoneAt, open: general.open ?? '', echo: called };
});
