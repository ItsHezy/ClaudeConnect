import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import * as webpush from 'web-push';
import { startDev } from '../dev.mjs';
import { setAsks } from '../lib/asks.js';
import { clip, isPushEndpoint, pushToPhone } from '../lib/push.js';
import { redis } from '../lib/redis.js';

const CLAUDE = 'c'.repeat(43);
let server;

const call = async (method, path, { token, body } = {}) => {
  const res = await fetch(`${server.url}/api/${path}`, {
    method,
    headers: { ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const pair = async () => {
  const { body } = await call('POST', 'pair/start', { token: CLAUDE });
  return (await call('POST', 'pair/finish', { body: { code: body.code, device: 'Test' } })).body.token;
};

before(async () => {
  const keys = webpush.generateVAPIDKeys();
  server = await startDev({
    env: { CLAUDE_TOKEN: CLAUDE, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey },
  });
});
after(() => server.close());

test('every private route refuses missing and wrong tokens', async () => {
  for (const [method, path] of [
    ['GET', 'messages'], ['POST', 'messages'], ['GET', 'sync'], ['POST', 'chat'], ['POST', 'ask'], ['POST', 'pc'], ['POST', 'push'], ['PUT', 'file'], ['GET', 'file'],
    ['GET', 'status'], ['POST', 'pair/start'], ['POST', 'pair/remove'],
  ]) {
    assert.equal((await call(method, path)).status, 401, path);
    assert.equal((await call(method, path, { token: 'nope' })).status, 401, path);
  }
});

test('a pairing code works once, in any typing style', async () => {
  const { body } = await call('POST', 'pair/start', { token: CLAUDE });
  const typed = `${body.code.slice(0, 4)}-${body.code.slice(4)}`.toLowerCase();
  const first = await call('POST', 'pair/finish', { body: { code: typed } });
  assert.equal(first.status, 200);
  assert.ok(first.body.token && first.body.vapid);
  assert.equal((await call('POST', 'pair/finish', { body: { code: typed } })).status, 403);
});

test('a code dies after ten wrong guesses', async () => {
  const { body } = await call('POST', 'pair/start', { token: CLAUDE });
  for (let i = 0; i < 10; i++) {
    assert.equal((await call('POST', 'pair/finish', { body: { code: 'WRONG' } })).status, 403);
  }
  assert.equal((await call('POST', 'pair/finish', { body: { code: body.code } })).status, 403);
});

const CHAT = 'local_chat-0001';
const OTHER = 'local_chat-0002';
const meta = (id, extra) => ({ id, title: `T ${id}`, project: 'P', at: 5, ...extra });
const say = (token, text, cid, chat = CHAT) => call('POST', 'messages', { token, body: { chat, text, cid } });
const chatOf = async (token, id = CHAT) =>
  (await call('GET', 'sync', { token })).body.chats.find((c) => c.id === id);
const openChats = (...chats) => call('POST', 'pc', { token: CLAUDE, body: { chats } });

test('messages flow both ways with gapless ids and read marks', async () => {
  const phone = await pair();
  await openChats(meta(CHAT), meta(OTHER));
  const a = await say(CLAUDE, 'Done!', 'aaaaaaaa1');
  assert.equal(a.body.push, 'no-device');
  const b = await say(phone, 'Nice 🎉', 'bbbbbbbb1');
  assert.equal(b.body.message.id, a.body.message.id + 1);
  assert.equal(b.body.message.from, 'phone');

  const list = await call('GET', `messages?chat=${CHAT}&after=${a.body.message.id}`, { token: CLAUDE });
  assert.deepEqual(list.body.messages.map((m) => m.text), ['Nice 🎉']);
  const sync = await call('GET', `sync?chat=${CHAT}&after=${a.body.message.id}`, { token: phone });
  assert.deepEqual(sync.body.messages, list.body.messages);
  assert.equal((await chatOf(phone)).last.text, 'Nice 🎉');

  await call('POST', 'chat', { token: CLAUDE, body: { chat: CHAT, read: 9999 } });
  assert.equal((await chatOf(phone)).readClaude, b.body.message.id, 'cannot read past the end');
  await call('POST', 'chat', { token: CLAUDE, body: { chat: CHAT, read: 1 } });
  assert.equal((await chatOf(phone)).readClaude, b.body.message.id, 'never moves backwards');
  assert.equal((await chatOf(phone)).readPhone, 0, 'each side has its own mark');
});

test('chats do not mix', async () => {
  const phone = await pair();
  await say(phone, 'only here', 'other-0001', OTHER);
  const here = await call('GET', `messages?chat=${CHAT}`, { token: CLAUDE });
  assert.ok(!here.body.messages.some((m) => m.text === 'only here'));
  assert.equal((await chatOf(phone, OTHER)).last.id, 1);
  assert.equal((await say(phone, 'x', 'nochat-001', 'local_unknown')).status, 404);
  assert.equal((await say(phone, 'x', 'nochat-001', '../bad|id')).status, 400);
});

test('archived chats leave the list and keep their messages', async () => {
  const phone = await pair();
  await openChats(meta(CHAT));
  assert.equal(await chatOf(phone, OTHER), undefined);
  await openChats(meta(CHAT), meta(OTHER, { title: 'Back' }));
  const back = await chatOf(phone, OTHER);
  assert.equal(back.title, 'Back');
  assert.equal(back.last.text, 'only here');
});

test('state, send now and hiding', async () => {
  const phone = await pair();
  assert.equal((await chatOf(phone)).state, 'away');
  await call('POST', 'pc', { token: CLAUDE, body: { states: { [CHAT]: 'busy' } } });
  assert.equal((await chatOf(phone)).state, 'busy');
  assert.equal((await chatOf(phone, OTHER)).state, 'away');
  await call('POST', 'pc', { token: CLAUDE, body: { states: { [OTHER]: 'ready' } } });
  assert.equal((await chatOf(phone, OTHER)).state, 'ready');
  assert.equal((await call('POST', 'pc', { token: CLAUDE, body: { states: { [CHAT]: 'x' } } })).status, 400);
  assert.equal((await call('POST', 'pc', { token: phone, body: {} })).status, 403);

  const { id } = (await say(phone, 'hey', 'urgent-01')).body.message;
  assert.equal((await call('POST', 'chat', { token: CLAUDE, body: { chat: CHAT, urgent: id } })).status, 403);
  await call('POST', 'chat', { token: phone, body: { chat: CHAT, urgent: id } });
  const { chats } = (await call('POST', 'pc', { token: CLAUDE, body: {} })).body;
  assert.equal(chats.find((c) => c.id === CHAT).urgent, id);

  await call('POST', 'chat', { token: phone, body: { chat: CHAT, hidden: true } });
  assert.equal((await chatOf(phone)).hidden, true);
  await say(CLAUDE, 'I am back', 'hidden-001');
  assert.equal((await chatOf(phone)).hidden, false, 'a text from Claude brings it back');
  await call('POST', 'chat', { token: phone, body: { chat: OTHER, hidden: true } });
  assert.equal((await chatOf(phone, OTHER)).hidden, true);
  await call('POST', 'chat', { token: phone, body: { chat: OTHER, hidden: false } });
  assert.equal((await chatOf(phone, OTHER)).hidden, false);
});

test('a retried send is stored once', async () => {
  const one = await say(CLAUDE, 'once', 'retry-me-1');
  const two = await say(CLAUDE, 'once', 'retry-me-1');
  assert.equal(one.body.message.id, two.body.message.id);
  assert.equal(two.body.push, 'duplicate');
});

test('parallel sends all get their own id', async () => {
  const sent = await Promise.all(Array.from({ length: 12 }, (_, i) => say(CLAUDE, `p${i}`, `parallel-${i}`)));
  assert.equal(new Set(sent.map((s) => s.body.message.id)).size, 12);
});

test('bad input is refused', async () => {
  for (const [text, cid] of [[undefined, 'xxxxxxxx'], ['  ', 'xxxxxxxx'], ['x'.repeat(8001), 'xxxxxxxx'], ['hi', undefined]]) {
    assert.equal((await say(CLAUDE, text, cid)).status, 400);
  }
  assert.equal((await call('GET', `messages?chat=${CHAT}&after=-1`, { token: CLAUDE })).status, 400);
});

test('pairing a new phone cuts off the old one, and remove cuts off the last', async () => {
  const old = await pair();
  const current = await pair();
  assert.equal((await call('GET', 'sync', { token: old })).status, 401);
  assert.equal((await call('GET', 'sync', { token: current })).status, 200);
  assert.equal((await call('POST', 'pair/start', { token: current })).status, 403);
  await call('POST', 'pair/remove', { token: CLAUDE });
  assert.equal((await call('GET', 'sync', { token: current })).status, 401);
});

test('only Google push endpoints are accepted', async () => {
  assert.ok(isPushEndpoint('https://fcm.googleapis.com/wp/abc'));
  for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.test/x', 'https://169.254.169.254/', 'x']) {
    assert.ok(!isPushEndpoint(bad), bad);
  }
  const phone = await pair();
  const body = { endpoint: 'https://evil.test/', p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) };
  assert.equal((await call('POST', 'push', { token: phone, body })).status, 400);
});

test('push reports sent, failed and drops a dead device', async () => {
  const save = () => redis('SET', 'cc:push', JSON.stringify({ endpoint: 'https://fcm.googleapis.com/wp/x', p256dh: 'p', auth: 'a' }));
  const message = { chat: CHAT, title: 'T', id: 1, at: 1, text: 'hi' };
  await save();
  assert.equal(await pushToPhone(message, async () => {}), 'sent');
  assert.equal(await pushToPhone(message, async () => { throw Object.assign(new Error(), { statusCode: 500 }); }), 'failed');
  assert.ok(await redis('GET', 'cc:push'));
  assert.equal(await pushToPhone(message, async () => { throw Object.assign(new Error(), { statusCode: 410 }); }), 'failed');
  assert.equal(await redis('GET', 'cc:push'), null);
});

test('long text is clipped to fit a push, never mid-character', () => {
  assert.equal(clip('short'), 'short');
  for (const text of ['🎉'.repeat(3000), '\n"'.repeat(4000), 'ä'.repeat(8000)]) {
    const out = clip(text);
    assert.ok(Buffer.byteLength(JSON.stringify(out)) < 2500);
    assert.ok(out.endsWith('…') && !out.includes('\uFFFD'));
  }
});

const upload = (token, id, bytes) =>
  fetch(`${server.url}/api/file?id=${id}`, { method: 'PUT', headers: { authorization: `Bearer ${token}` }, body: bytes });
const download = (token, id) =>
  fetch(`${server.url}/api/file?id=${id}`, { headers: { authorization: `Bearer ${token}` } });

test('files travel both ways unchanged and need no text', async () => {
  const phone = await pair();
  await openChats(meta(CHAT));
  const bytes = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 7) % 256));
  const id = 'file-0123456789abcdef';
  assert.equal((await upload(CLAUDE, id, bytes)).status, 200);
  const file = { id, name: 'shot.png', type: 'image/png', size: bytes.length, w: 10, h: 20 };
  const sent = await call('POST', 'messages', { token: CLAUDE, body: { chat: CHAT, cid: 'file-msg-1', file } });
  assert.equal(sent.status, 200);
  const chat = await chatOf(phone);
  assert.equal(chat.last.text, '📷 Picture');
  const { messages } = (await call('GET', `sync?chat=${CHAT}&after=${chat.last.id - 1}`, { token: phone })).body;
  assert.deepEqual(messages[0].file, file);
  assert.equal(messages[0].text, '');
  assert.deepEqual(Buffer.from(await (await download(phone, id)).arrayBuffer()), bytes);
});

test('bad files are refused', async () => {
  const file = { id: 'file-never-uploaded', name: 'a.txt', type: 'text/plain', size: 3 };
  const post = (f) => call('POST', 'messages', { token: CLAUDE, body: { chat: CHAT, cid: 'file-msg-2', file: f } });
  assert.equal((await post(file)).status, 409);
  assert.equal((await post({ ...file, type: 'nonsense' })).status, 400);
  assert.equal((await post({ ...file, id: '../x' })).status, 400);
  assert.equal((await upload(CLAUDE, 'file-0123456789too-big', Buffer.alloc(3_000_001))).status, 413);
  assert.equal((await upload(CLAUDE, 'file-0123456789empty', '')).status, 400);
  assert.equal((await download(CLAUDE, 'file-0123456789missing')).status, 404);
  assert.equal((await download('nope', 'file-0123456789abcdef')).status, 401);
});

test('a large file stays on the PC and only its message goes through', async () => {
  const phone = await pair();
  await openChats(meta(CHAT));
  const file = { id: 'file-0123456789large', name: 'film.mp4', type: 'video/mp4', size: 13_800_000, path: 'F:\\Film\\film.mp4', at: 1_700_000_000_000 };
  const post = (token, f, cid) => call('POST', 'messages', { token, body: { chat: CHAT, cid, file: f } });
  assert.equal((await post(CLAUDE, file, 'file-msg-3')).status, 200);
  const { last } = await chatOf(phone);
  assert.equal(last.text, '📎 film.mp4');
  assert.deepEqual((await call('GET', `sync?chat=${CHAT}&after=${last.id - 1}`, { token: phone })).body.messages[0].file, file);
  assert.equal((await post(CLAUDE, { ...file, path: '' }, 'file-msg-4')).status, 400);
  assert.equal((await post(CLAUDE, { ...file, at: 'now' }, 'file-msg-4')).status, 400);
  assert.equal((await post(phone, file, 'file-msg-4')).status, 400);
});

test('a part of a large file goes from the PC to the phone once', async () => {
  const phone = await pair();
  const part = (method, token, body) => fetch(`${server.url}/api/file?id=part-0123456789abcdef&once=1`, { method, headers: { authorization: `Bearer ${token}` }, body });
  const bytes = Buffer.from(Array.from({ length: 9000 }, (_, i) => (i * 13) % 256));
  assert.equal((await part('PUT', phone, bytes)).status, 403);
  assert.equal((await part('PUT', CLAUDE, bytes)).status, 200);
  assert.equal((await part('GET', CLAUDE)).status, 403);
  assert.equal((await download(phone, 'part-0123456789abcdef')).status, 404);
  assert.deepEqual(Buffer.from(await (await part('GET', phone)).arrayBuffer()), bytes);
  assert.equal((await part('GET', phone)).status, 404);
});

const LIVE = 'local_chat-live1';
const event = (n, t = `event ${n}`) => ({ n, at: n, k: 'text', t });
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => event(from + i));
const feed = (events) => call('POST', 'pc', { token: CLAUDE, body: { live: [{ chat: LIVE, events }] } });
const look = async (token, live, chat = LIVE) =>
  (await call('GET', `sync?chat=${chat}&after=0&live=${live}`, { token })).body.events.map((e) => e.n);
const setLive = (token, live) => call('POST', 'chat', { token, body: { chat: LIVE, live } });

test('live events only flow while the user has them switched on', async () => {
  const phone = await pair();
  await openChats(meta(LIVE), meta(CHAT));
  await feed(range(1, 3));
  assert.deepEqual(await look(phone, 0), []);
  assert.equal((await setLive(CLAUDE, true)).status, 403);
  assert.equal((await setLive(phone, true)).status, 200);
  const { body } = await feed(range(1, 3));
  assert.equal(body.chats.find((c) => c.id === LIVE).live.total, 3);
  assert.deepEqual(await look(phone, 0), [1, 2, 3]);
  assert.deepEqual(await look(phone, 2), [3]);
  assert.deepEqual(await look(phone, 3), []);
  assert.deepEqual(await look(phone, 0, CHAT), []);
});

test('a repeated or overlapping upload adds nothing twice, a gap is refused', async () => {
  const phone = await pair();
  await feed(range(1, 3));
  await feed(range(2, 5));
  assert.deepEqual(await look(phone, 0), [1, 2, 3, 4, 5]);
  await feed(range(7, 8));
  assert.deepEqual(await look(phone, 0), [1, 2, 3, 4, 5]);
});

test('long and expired live lists keep their numbers', async () => {
  const phone = await pair();
  for (let from = 6; from <= 806; from += 100) await feed(range(from, from + 99));
  assert.deepEqual(await look(phone, 0), range(656, 905).map((e) => e.n));
  assert.deepEqual(await look(phone, 900), [901, 902, 903, 904, 905]);
  await redis('DEL', `cc:l:${LIVE}`);
  assert.deepEqual(await look(phone, 900), []);
  await feed(range(906, 907));
  assert.deepEqual(await look(phone, 900), [906, 907]);
  await setLive(phone, false);
  assert.deepEqual(await look(phone, 900), []);
});

test('an idle poll of the open app costs one database command', async () => {
  const phone = await pair();
  await setLive(phone, true);
  const last = (await chatOf(phone, CHAT)).last.id;
  await look(phone, 907);
  const real = globalThis.fetch;
  let commands = 0;
  globalThis.fetch = (url, init) => {
    if (init?.method === 'POST' && String(url) === process.env.KV_REST_API_URL) commands++;
    return real(url, init);
  };
  try {
    await call('GET', `sync?chat=${LIVE}&after=0&live=907`, { token: phone });
    await call('GET', `sync?chat=${CHAT}&after=${last}&away`, { token: phone });
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(commands, 2);
});

const ASK = 'local_ask-00001';
const ask = (id, extra) => ({ id: `${id}-0000-0000-0000`, at: 7, tool: 'Bash', title: 'List files', body: 'ls', lang: 'bash', ...extra });
const report = (asks, more) => call('POST', 'pc', { token: CLAUDE, body: { asks: [{ chat: ASK, asks }], states: { [ASK]: 'busy' }, ...more } });
const answer = (token, id, allow) => call('POST', 'ask', { token, body: { chat: ASK, id: `${id}-0000-0000-0000`, allow } });

test('a permission prompt is answered once, and only by the phone', async () => {
  const phone = await pair();
  await openChats(meta(ASK));
  await report([ask('aaaa'), ask('bbbb', { title: 'Second' })]);
  assert.deepEqual((await chatOf(phone, ASK)).asks.map((a) => [a.title, a.answer]), [['List files', null], ['Second', null]]);
  assert.equal((await answer(CLAUDE, 'aaaa', true)).status, 403);
  assert.equal((await answer(phone, 'aaaa', 'yes')).status, 400);
  assert.equal((await answer(phone, 'cccc', true)).status, 409);
  assert.equal((await answer(phone, 'aaaa', false)).body.answer, 'deny');
  assert.equal((await answer(phone, 'aaaa', true)).body.answer, 'deny');
  const { body } = await report([ask('aaaa'), ask('bbbb')]);
  assert.deepEqual(body.chats.find((c) => c.id === ASK).asks.map((a) => a.answer), ['deny', null]);
});

test('a closed prompt disappears together with its answer', async () => {
  const phone = await pair();
  await report([ask('bbbb')]);
  assert.equal((await answer(phone, 'aaaa', true)).status, 409);
  await report([]);
  assert.deepEqual((await chatOf(phone, ASK)).asks, []);
  assert.equal(await redis('HGET', 'cc:index', `${ASK}|asks`), null);
  assert.equal(await redis('HGET', 'cc:index', `${ASK}|a:aaaa-0000-0000-0000`), null);
  // The same goes for a session that ended without saying so.
  await report([ask('dddd')]);
  await call('POST', 'pc', { token: CLAUDE, body: { states: { [ASK]: 'away' } } });
  assert.deepEqual((await chatOf(phone, ASK)).asks, []);
  assert.equal((await answer(phone, 'dddd', true)).status, 409);
});

test('only prompts marked for it are announced, and withdrawn when the PC was faster', async () => {
  const known = { id: ASK, asks: [] };
  const first = await setAsks(known, [ask('eeee', { notify: true }), ask('ffff')]);
  assert.deepEqual([first.fresh.map((a) => a.id.slice(0, 4)), first.gone], [['eeee'], []]);
  assert.deepEqual((await setAsks(known, [ask('eeee', { notify: true })])).fresh, []);
  assert.deepEqual((await setAsks(known, [])).gone, [ask('eeee').id]);
  known.asks = [{ ...ask('gggg', { notify: true }), answer: 'allow' }];
  assert.deepEqual((await setAsks(known, [])).gone, []);
});

test('events are moved to the server clock when the PC clock is off', async () => {
  const chat = 'local_clock-0001';
  const phone = await pair();
  await openChats(meta(chat));
  await call('POST', 'chat', { token: phone, body: { chat, live: true } });
  const now = Date.now() + 60_000;
  await call('POST', 'pc', { token: CLAUDE, body: { now, live: [{ chat, events: [{ n: 1, at: now, k: 'text', t: 'x' }] }] } });
  const { body } = await call('GET', `sync?chat=${chat}&live=0`, { token: phone });
  assert.ok(Math.abs(body.events[0].at - Date.now()) < 5000);
});

test('the side panel is only stored while someone looks, and sent once', async () => {
  const phone = await pair();
  await openChats(meta(CHAT));
  const look = async (has) => (await call('GET', `sync?chat=${CHAT}&panel=${has}`, { token: phone })).body.panel;
  assert.equal((await chatOf(phone)).panel.watch, 0);
  assert.equal(await look(''), null);
  assert.ok((await chatOf(phone)).panel.watch > 0);
  const panels = [{ chat: CHAT, hash: 'aaaabbbb', panel: { plan: [{ text: 'x', state: 'pending' }] } }];
  assert.equal((await call('POST', 'pc', { token: phone, body: { panels } })).status, 403);
  assert.equal((await call('POST', 'pc', { token: CLAUDE, body: { panels } })).status, 200);
  assert.equal((await look('')).plan[0].text, 'x');
  assert.equal(await look('aaaabbbb'), null);
  assert.equal((await call('POST', 'pc', { token: CLAUDE, body: { panels: [{ chat: CHAT, hash: '', panel: {} }] } })).status, 400);
});
