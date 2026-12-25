import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import * as webpush from 'web-push';
import { startDev } from '../dev.mjs';
import { redis } from '../lib/redis.js';

const CLAUDE = 'c'.repeat(43);
const CHAT = 'local_bell-test';
let server;
let phone;
const call = async (method, path, body, token = phone) => {
  const res = await fetch(`${server.url}/api/${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const pc = async (body = {}) => (await call('POST', 'pc', body, CLAUDE)).body;
const uuid = () => crypto.randomUUID();

/** Listens like a client. `next()` resolves with what rings within a moment, or null. */
async function listen({ url, token }) {
  const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' } });
  if (!res.ok) return { status: res.status };
  const heard = [];
  let over = false;
  (async () => {
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = ''; // A long line arrives in pieces.
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true }));
      if (done) return (over = true);
      const lines = (rest + value).split('\n');
      rest = lines.pop();
      for (const line of lines) if (line.startsWith('data: message,')) heard.push(line.split(',').slice(2).join(','));
    }
  })();
  const next = async () => {
    for (let i = 0; i < 30 && !heard.length; i++) await new Promise((r) => setTimeout(r, 10));
    return heard.shift() ?? null;
  };
  return { status: 200, next, over: () => over };
}

before(async () => {
  const keys = webpush.generateVAPIDKeys();
  server = await startDev({ env: { CLAUDE_TOKEN: CLAUDE, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey } });
  const { body } = await call('POST', 'pair/start', undefined, CLAUDE);
  phone = (await call('POST', 'pair/finish', { code: body.code, device: 'Test' }, '')).body.token;
  await pc({ chats: [{ id: CHAT, title: 'T', project: 'P', at: 1 }] });
});
after(() => server.close());

test('each side hears the other at once, and nothing it did itself', async () => {
  const atPc = await listen((await pc({ bell: true })).bell);
  const onPhone = await listen((await call('GET', 'sync?bell')).body.bell);
  await call('GET', `sync?chat=${CHAT}`);
  assert.equal(await atPc.next(), '1'); // The app was opened.
  await call('GET', `sync?chat=${CHAT}`);
  assert.equal(await atPc.next(), null); // It is still open.
  await call('POST', 'messages', { chat: CHAT, text: 'Hallo', cid: uuid() });
  assert.equal(await atPc.next(), '1');
  assert.equal(await onPhone.next(), null);
  await call('POST', 'messages', { chat: CHAT, text: 'Hi', cid: uuid() }, CLAUDE);
  assert.equal(await onPhone.next(), '1');
  await pc({ states: { [CHAT]: 'busy' } });
  assert.equal(await onPhone.next(), '1');
  await pc({ states: { [CHAT]: 'busy' }, still: true });
  assert.equal(await onPhone.next(), null);
  assert.equal(await atPc.next(), null);
  assert.equal((await pc()).open, CHAT);
});

test('text that is being written goes straight to the phone', async () => {
  const onPhone = await listen((await call('GET', 'sync?bell')).body.bell);
  await pc({ say: { chat: CHAT, text: 'Hallo,\nWelt' } });
  assert.deepEqual(JSON.parse(await onPhone.next()), { chat: CHAT, text: 'Hallo,\nWelt' });
  assert.equal((await call('POST', 'pc', { say: { chat: '~', text: 'x' } }, CLAUDE)).status, 400);
});

test('a look after a notification does not count as holding the phone', async () => {
  const before = (await pc()).open;
  await call('GET', 'sync?chat=local_other-chat&away');
  assert.equal((await pc()).open, before);
});

test('the key opens nothing else, and an unpaired phone hears nothing more', async () => {
  const { bell } = (await call('GET', 'sync?bell')).body;
  assert.equal((await listen({ ...bell, url: bell.url.replace('phone', 'pc') })).status, 401);
  const onPhone = await listen(bell);
  await call('POST', 'pair/remove', undefined, CLAUDE);
  assert.equal((await listen(bell)).status, 401);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(onPhone.over(), true);
  // The next phone gets another channel, in case a database does not cut off the old one.
  const { body } = await call('POST', 'pair/start', undefined, CLAUDE);
  phone = (await call('POST', 'pair/finish', { code: body.code, device: 'Neu' }, '')).body.token;
  assert.notEqual((await call('GET', 'sync?bell')).body.bell.url, bell.url);
});

test('whoever asks for it hears an echo, and only they do', async () => {
  const atPc = await listen((await pc({ bell: true })).bell);
  const { body } = await call('POST', 'pair/start', undefined, CLAUDE);
  phone = (await call('POST', 'pair/finish', { code: body.code, device: 'Test' }, '')).body.token;
  const onPhone = await listen((await call('GET', 'sync?bell')).body.bell);
  assert.equal((await pc({ echo: true })).echo, true);
  assert.equal(await atPc.next(), 'echo');
  assert.equal(await onPhone.next(), null);
  assert.equal((await call('GET', 'sync?away&echo')).body.echo, true);
  assert.equal(await onPhone.next(), 'echo');
  assert.equal(await atPc.next(), null);
  assert.equal((await call('GET', 'sync?away')).body.echo, false);
  assert.equal(await onPhone.next(), null);
});

test('the phone learns how long ago the PC reported', async () => {
  await pc({ states: { [CHAT]: 'idle' } });
  const age = (await call('GET', 'sync?away')).body.pc;
  assert.ok(age >= 0 && age < 2000, String(age));
  await redis('HSET', 'cc:index', '~|pc', Date.now() - 60_000);
  assert.ok((await call('GET', `sync?chat=${CHAT}`)).body.pc >= 60_000);
  // The app is open now, so an ordinary look of the PC counts as well.
  await pc();
  assert.ok((await call('GET', 'sync?away')).body.pc < 2000);
});

test('a database that drops the line once is asked again, but nothing is added twice', async () => {
  const real = globalThis.fetch;
  let calls = 0;
  let broken = 1;
  globalThis.fetch = (...args) => {
    calls++;
    return broken-- > 0 ? Promise.reject(new TypeError('fetch failed')) : real(...args);
  };
  try {
    assert.equal(await redis('SET', 'cc:x', 'a').catch(() => 'failed'), 'failed');
    assert.equal(calls, 1);
    broken = 0;
    await redis('SET', 'cc:x', 'b');
    broken = 1;
    calls = 0;
    assert.equal(await redis('GET', 'cc:x'), 'b');
    assert.equal(calls, 2);
    broken = 1;
    calls = 0;
    await assert.rejects(redis('RPUSH', 'cc:list', 'x'));
    assert.equal(calls, 1);
    broken = 2;
    await assert.rejects(redis('GET', 'cc:x'));
  } finally {
    globalThis.fetch = real;
  }
});

test('the browser of the PC passes straight through, each way only from the right side, and nothing stays', async () => {
  const atPc = await listen((await pc({ bell: true })).bell);
  const onPhone = await listen((await call('GET', 'sync?bell')).body.bell);
  const v = uuid();
  const picture = 'A'.repeat(300_000);
  assert.deepEqual(await pc({ view: { v, k: 1, parts: [{ x: 0, y: 0, w: 1, h: 1, data: picture }] } }), { ok: true });
  assert.equal(JSON.parse(await onPhone.next()).view.parts[0].data, picture);
  assert.deepEqual((await call('POST', 'sync', { look: { v, n: 1, ops: [['text', 'Größe, €']] } })).body, { ok: true });
  assert.deepEqual(JSON.parse(await atPc.next()).look.ops, [['text', 'Größe, €']]);
  assert.equal(await atPc.next(), null);
  // The phone cannot send pictures, the PC no taps, and a stranger neither.
  assert.equal((await call('POST', 'pc', { view: { v } })).status, 403);
  assert.equal((await call('POST', 'sync', { look: { v } }, CLAUDE)).status, 403);
  assert.equal((await call('POST', 'sync', { look: { v } }, 'x'.repeat(43))).status, 401);
  assert.equal((await call('POST', 'sync', { look: { v: 'x' } })).status, 400);
  assert.equal((await call('POST', 'sync', { look: { v, ops: [['text', 'x'.repeat(40_000)]] } })).status, 413);
  assert.equal(await atPc.next(), null);
  assert.ok(!JSON.stringify(await redis('HGETALL', 'cc:index')).includes(v));
});
