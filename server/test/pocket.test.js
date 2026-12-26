import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import * as webpush from 'web-push';
import { startDev } from '../dev.mjs';
import { redis } from '../lib/redis.js';

const CLAUDE = 'c'.repeat(43);
let server;
let phone;
const call = async (method, path, body, token = phone) => {
  const res = await fetch(`${server.url}/api/${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const pc = async (body = {}) => (await call('POST', 'pc', body, CLAUDE)).body;
const uuid = () => crypto.randomUUID();

before(async () => {
  const keys = webpush.generateVAPIDKeys();
  server = await startDev({ env: { CLAUDE_TOKEN: CLAUDE, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey } });
  const { body } = await call('POST', 'pair/start', undefined, CLAUDE);
  phone = (await call('POST', 'pair/finish', { code: body.code, device: 'Test' }, '')).body.token;
});
after(() => server.close());

test('an order reaches the PC once it is answered it is gone, and the phone gets the answer', async () => {
  const id = uuid();
  assert.equal((await call('POST', 'sync', { id, kind: 'usage' })).status, 200);
  assert.deepEqual((await call('GET', `sync?order=${id}`)).body, { done: false, taken: false });
  assert.deepEqual((await pc()).todo.map((o) => [o.id, o.kind]), [[id, 'usage']]);
  assert.deepEqual((await call('GET', `sync?order=${id}`)).body, { done: false, taken: true });
  assert.deepEqual((await pc({ done: [{ id, ok: true, result: { percent: 34 } }] })).todo, []);
  assert.deepEqual((await call('GET', `sync?order=${id}`)).body, { done: true, ok: true, result: { percent: 34 } });
});

test('only the phone gives orders, and only known ones', async () => {
  assert.equal((await call('POST', 'sync', { id: uuid(), kind: 'usage' }, CLAUDE)).status, 403);
  assert.equal((await call('GET', `sync?order=${uuid()}`, undefined, CLAUDE)).status, 403);
  assert.equal((await call('POST', 'sync', { id: uuid(), kind: 'format-disk' })).status, 400);
  assert.equal((await call('POST', 'sync', { id: 'x', kind: 'usage' })).status, 400);
  assert.equal((await call('POST', 'sync', { id: uuid(), kind: 'new', chat: '~' })).status, 400);
});

test('a side question may bring along what was said before it, other orders stay short', async () => {
  const history = Array.from({ length: 5 }, (_, i) => ({ question: `Frage ${i}`, response: 'ä'.repeat(4000) }));
  const order = { id: uuid(), kind: 'btw', chat: 'local_seite', text: 'Und jetzt?', history };
  assert.equal((await call('POST', 'sync', order)).status, 200);
  const got = (await pc()).todo.find((o) => o.id === order.id);
  assert.deepEqual([got.kind, got.text, got.history], ['btw', 'Und jetzt?', history]);
  await pc({ done: [{ id: order.id, ok: true, result: { text: 'Das hier.' } }] });
  assert.deepEqual((await call('GET', `sync?order=${order.id}`)).body, { done: true, ok: true, result: { text: 'Das hier.' } });
  assert.equal((await call('POST', 'sync', { ...order, id: uuid(), kind: 'usage' })).status, 413);
  assert.equal((await call('POST', 'sync', { ...order, id: uuid(), text: 'x'.repeat(31_000) })).status, 413);
});

test('an order the phone gave up on does not run later', async () => {
  const id = uuid();
  await call('POST', 'sync', { id, kind: 'usage' });
  await call('POST', 'sync', { id, kind: 'drop' });
  assert.deepEqual((await pc()).todo, []);
});

test('an order the PC missed does not run later', async () => {
  const id = uuid();
  await redis('HSET', 'cc:index', `~|do:${id}`, JSON.stringify({ id, kind: 'stop', at: Date.now() - 121_000 }));
  assert.deepEqual((await pc()).todo, []);
  assert.equal(await redis('HGET', 'cc:index', `~|do:${id}`), null);
});

test('a new chat takes texts at once and survives a chat list that does not know it yet', async () => {
  const chat = `pocket_${uuid()}`;
  await call('POST', 'sync', { id: uuid(), kind: 'new', chat, title: 'Hallo', project: 'Spiel', folder: 'F:/x' });
  assert.equal((await call('POST', 'messages', { chat, text: 'Hallo', cid: uuid() })).status, 200);
  const { chats } = await pc({ chats: [] });
  assert.deepEqual(chats.map((c) => [c.id, c.title, c.project]), [[chat, 'Hallo', 'Spiel']]);
  await redis('HSET', 'cc:index', `${chat}|meta`, JSON.stringify({ title: 'Hallo', project: 'Spiel', at: Date.now() - 200_000, starred: false }));
  assert.deepEqual((await pc({ chats: [] })).chats, []);
});

const CHAT = 'local_pocket-test';
const open = () => pc({ chats: [{ id: CHAT, title: 'T', project: 'P', at: 1 }] });

test('settings of a chat travel with the list, and the PC learns that the app is open', async () => {
  await open();
  const info = { model: 'claude-opus-5-6', effort: 'high', mode: 'plan', folder: 'F:/x', here: true, used: 10, max: 100 };
  await pc({ info: { [CHAT]: info } });
  const { body } = await call('GET', 'sync');
  assert.deepEqual(body.chats.find((c) => c.id === CHAT).info, info);
  assert.ok(Date.now() - (await pc()).phoneAt < 5000);
});

test('a question is answered with picks, a permission prompt is not', async () => {
  await open();
  const base = { at: 1, tool: 'Bash', title: 't', body: 'b', lang: 'bash' };
  const q = { ...base, id: 'q'.repeat(20), kind: 'question', questions: [{ question: 'Farbe?', header: 'Farbe', multi: false, options: [{ label: 'Rot', text: 'warm' }] }] };
  const p = { ...base, id: 'p'.repeat(20) };
  await pc({ states: { [CHAT]: 'busy' }, asks: [{ chat: CHAT, asks: [q, p] }] });
  const answer = (body) => call('POST', 'ask', { chat: CHAT, ...body });
  assert.equal((await answer({ id: q.id, allow: true })).status, 400);
  assert.equal((await answer({ id: p.id, answers: { x: 'y' } })).status, 400);
  assert.equal((await answer({ id: q.id, answers: { 'Farbe?': 'Rot', other: 'dropped' } })).body.answer, '{"Farbe?":"Rot"}');
  assert.equal((await answer({ id: p.id, allow: true })).body.answer, 'allow');
  const { chats } = await pc();
  assert.deepEqual(chats.find((c) => c.id === CHAT).asks.map((a) => a.answer), ['{"Farbe?":"Rot"}', 'allow']);
});

test('expired live events are asked for again', async () => {
  await open();
  await call('POST', 'chat', { chat: CHAT, live: true });
  await pc({ live: [{ chat: CHAT, events: [1, 2].map((n) => ({ n, at: n, k: 'text', t: `e${n}` })) }] });
  assert.equal((await call('GET', `sync?chat=${CHAT}&live=0`)).body.events.length, 2);
  await redis('DEL', `cc:l:${CHAT}`);
  await call('GET', `sync?chat=${CHAT}&live=0`);
  const { live } = (await pc()).chats.find((c) => c.id === CHAT);
  assert.deepEqual([live.total, live.base], [2, 2]);
  await pc({ live: [{ chat: CHAT, events: [{ n: 3, at: 1, k: 'text', t: 'again' }] }] });
  assert.deepEqual((await call('GET', `sync?chat=${CHAT}&live=0`)).body.events.map((e) => e.t), ['again']);
});

test('an unchanged chat list is left out of the next look', async () => {
  await open();
  await pc({ states: { [CHAT]: 'idle' } });
  const { tag, chats } = (await call('GET', 'sync')).body;
  assert.ok(chats.length);
  const again = (await call('GET', `sync?tag=${tag}`)).body;
  assert.deepEqual([again.tag, again.chats, again.messages], [tag, undefined, []]);
  await pc({ states: { [CHAT]: 'busy' } });
  assert.ok((await call('GET', `sync?tag=${tag}`)).body.chats.length);
});
