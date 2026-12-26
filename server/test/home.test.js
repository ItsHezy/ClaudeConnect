import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { generateKeys } from '../lib/webpush.js';
import * as phone from './phone.mjs';

// The server on the web is a process of its own, as in real life: the PC runs the same code with another database.
const CLAUDE = 'c'.repeat(43);
const CHAT = 'local_home-test';
const folder = mkdtempSync(join(tmpdir(), 'cc-home-'));
const file = join(folder, 'config.json');
const database = join(folder, 'db.sqlite');
const config = () => JSON.parse(readFileSync(file, 'utf8'));
process.env.CLAUDE_CONNECT_CONFIG = file;
const vapid = generateKeys();
const PORT = 47000 + Math.floor(Math.random() * 700);

let web;
let url;
let token;
let home;
let startHome;
let lib;
let codes;
const rung = [];
const call = async (method, path, body, who = token) => {
  const res = await fetch(`${url}/api/${path}`, { method, headers: { authorization: `Bearer ${who}` }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const start = async () => {
  home = await startHome({ ring: (data) => rung.push(data), database, pause: 300 });
  for (let i = 0; i < 100 && config().home?.on && !home.on(); i++) await lib.sleep(20);
};
/** What the keeper does: hands on what comes over the server's line. */
async function listen() {
  const { url: at, token: key } = (await call('POST', 'pc', { bell: true }, CLAUDE)).body.bell;
  const res = await fetch(at, { method: 'POST', headers: { authorization: `Bearer ${key}` } });
  let rest = '';
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    for (const line of lines.filter((l) => l.startsWith('data: message,'))) {
      const text = line.split(',').slice(2).join(',');
      if (text.startsWith('{"wire"')) home.heard(JSON.parse(text).wire).catch(() => {});
    }
  }
}

before(async () => {
  web = spawn(process.execPath, ['--input-type=module', '-e', `
    import { startDev } from ${JSON.stringify(new URL('../dev.mjs', import.meta.url).href)};
    const { url } = await startDev({ env: { CLAUDE_TOKEN: '${CLAUDE}', VAPID_PUBLIC_KEY: '${vapid.publicKey}', VAPID_PRIVATE_KEY: '${vapid.privateKey}' } });
    console.log(url);`], { stdio: ['ignore', 'pipe', 'inherit'] });
  url = String(await new Promise((done) => web.stdout.once('data', done))).trim();
  writeFileSync(file, JSON.stringify({ url, token: CLAUDE, home: { port: PORT, vapid } }));
  lib = await import('../../skill/text-me/lib.mjs');
  ({ startHome, newCode: codes } = await import('../../skill/text-me/home.mjs'));
  const { body } = await call('POST', 'pair/start', undefined, CLAUDE);
  token = (await call('POST', 'pair/finish', { code: body.code, device: 'Test' }, '')).body.token;
  await call('POST', 'pc', { chats: [{ id: CHAT, title: 'Vorher', project: 'P', at: 1 }] }, CLAUDE);
  await call('POST', 'messages', { chat: CHAT, text: 'Noch im Netz', cid: 'first-message' });
  await start();
  listen().catch(() => {});
  await lib.sleep(200);
});
after(async () => {
  await home.close();
  web.kill();
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

let secret;
let box;
test('a phone that was paired before joins without a code, and everything moves to the PC', async () => {
  box = await phone.mailbox(call);
  secret = await phone.join(box, 'Mein Handy');
  assert.equal(secret.length, 32);
  assert.equal(config().home.on, undefined); // Nothing counts before the phone has used it.
  const s = await phone.through(secret, box);
  assert.equal(config().home.on, true);
  assert.equal(config().home.key, secret.toString('base64url'));
  const { status, body } = await s.call('GET', `sync?chat=${CHAT}`);
  assert.equal(status, 200);
  assert.equal(body.chats[0].title, 'Vorher');
  assert.equal(body.messages[0].text, 'Noch im Netz');
  await lib.sleep(200);
  // Nothing of it is left on the web, and what passes there says nothing.
  assert.deepEqual((await call('POST', 'pc', { move: { list: true } }, CLAUDE)).body.keys, []);
  assert.ok(existsSync(join(folder, 'backup-cloud.json')));
  assert.ok(box.packets.length > 1 && !box.packets.some((p) => /Vorher|Netz|chats/.test(Buffer.from(JSON.parse(p).wire, 'base64url').toString('latin1'))));
});

test('straight to the PC: requests, news and files', async () => {
  const s = await phone.direct(secret, PORT);
  assert.equal((await s.call('POST', 'messages', { chat: CHAT, text: 'Über die Leitung', cid: 'second-message' })).body.message.id, 2);
  assert.ok(rung.includes('1'));
  s.events.length = 0;
  // Claude's side goes through the same database, from this process and from others.
  await lib.api('POST', 'messages', { chat: CHAT, text: 'Hallo Handy', cid: 'third-message' });
  assert.equal(await s.event((e) => e === '1'), '1');
  const inside = JSON.parse(readFileSync(join(folder, 'state', 'home.json'), 'utf8'));
  const other = (key) => fetch(`http://127.0.0.1:${inside.port}/api/messages?chat=${CHAT}&after=0`, { headers: { authorization: `Bearer ${key}` } });
  assert.equal((await (await other(CLAUDE)).json()).messages.length, 3);
  assert.equal((await other('x'.repeat(43))).status, 401);
  const bytes = Buffer.alloc(2_900_000, 7);
  assert.equal((await s.call('PUT', 'file?id=file-0123456789abcdef', bytes, 'application/octet-stream')).status, 200);
  assert.ok((await s.call('GET', 'file?id=file-0123456789abcdef')).body.equals(bytes));
  assert.equal((await s.call('POST', 'pc', {})).status, 403); // The phone is not the PC.
  assert.equal((await s.call('GET', 'together')).status, 404);
  assert.equal(home.way(), 'direct');
  s.socket.destroy();
});

test('through the server: the answer to the next look comes by itself', async () => {
  const s = await phone.through(secret, box);
  const say = (text) => lib.api('POST', 'messages', { chat: CHAT, text, cid: `ahead-message-${text}` });
  const first = (await s.call('GET', `sync?tag=&chat=${CHAT}&after=0&live=0`)).body;
  const pathOf = (r, old = {}) => `sync?tag=${r.tag}&chat=${CHAT}&after=${r.messages.at(-1)?.id ?? old.after}&live=0`;
  // A phone that does not know about it only hears that there is something.
  await say('A');
  assert.equal(await s.event((e) => e === '1'), '1');
  assert.equal(s.ahead.length, 0);
  s.wantsAhead = true;
  const second = (await s.call('GET', pathOf(first))).body;
  assert.equal(second.messages.at(-1).text, 'A');
  await lib.sleep(400);
  s.events.length = s.ahead.length = 0;
  await say('B');
  await lib.sleep(500);
  await say('C');
  await lib.api('POST', 'pc', { say: { chat: CHAT, text: 'tippt' } });
  await lib.sleep(600);
  // Each one answers exactly what the phone would have asked after the one before, so it never has to.
  assert.equal(s.ahead.length, 2);
  assert.equal(s.ahead[0].path, pathOf(second));
  assert.deepEqual(s.ahead[0].body.messages.map((m) => m.text), ['B']);
  assert.equal(s.ahead[1].path, pathOf(s.ahead[0].body));
  assert.deepEqual(s.ahead[1].body.messages.map((m) => m.text), ['C']);
  assert.ok(!s.events.includes('1') && s.events.some((e) => e.includes('tippt')), s.events.join());
  // A look from the background is not followed.
  const third = pathOf(s.ahead[1].body);
  await s.call('GET', `${third}&away`);
  await s.call('GET', third);
  // News without anything in this look, such as the answer to an order, still ring.
  s.events.length = s.ahead.length = 0;
  await lib.api('POST', 'pc', { done: [{ id: crypto.randomUUID(), ok: true, result: {} }] });
  assert.equal(await s.event((e) => e === '1'), '1');
  assert.equal(s.ahead.length, 0);
});

test('through the server: large answers in pieces, bundled news, and nothing twice', async () => {
  const s = await phone.through(secret, box);
  const bytes = Buffer.from(Array.from({ length: 1_300_000 }, (_, i) => (i * 31) & 255));
  await lib.transfer('PUT', 'file?id=file-relay-0123456789', bytes);
  assert.ok((await s.call('GET', 'file?id=file-relay-0123456789')).body.equals(bytes));
  await lib.sleep(400);
  s.events.length = 0;
  for (let i = 0; i < 5; i++) await lib.api('POST', 'messages', { chat: CHAT, text: `Nummer ${i}`, cid: `bundle-message-${i}` });
  await lib.api('POST', 'pc', { say: { chat: CHAT, text: 'a' } });
  await lib.api('POST', 'pc', { say: { chat: CHAT, text: 'ab' } });
  await lib.sleep(700);
  assert.ok(s.events.filter((e) => e === '1').length <= 2, s.events.join());
  assert.equal(JSON.parse(s.events.findLast((e) => e.startsWith('{'))).text, 'ab');
  // The same packet again does nothing.
  const frame = s.frame({ i: 99, m: 'POST', p: 'messages', t: 'application/json' }, Buffer.from(JSON.stringify({ chat: CHAT, text: 'einmal', cid: 'only-once-here' })));
  let answers = 0;
  s.waits.set(99, () => answers++);
  await box.send(frame);
  await box.send(frame);
  frame[frame.length - 1] ^= 1;
  await box.send(frame);
  await lib.sleep(300);
  assert.equal(answers, 1);
});

test('who sends a lot through the server gets the news less often, but gets them', async () => {
  let sent = 0;
  const { openWire } = await import('../../skill/text-me/wire.mjs');
  const wire = openWire({ secrets: () => [secret], answer: async () => ({ s: 200, t: 'text/plain', body: Buffer.alloc(0) }), relay: async (text) => (sent++, wireBox.hear(Buffer.from(text, 'base64url').subarray(1)), true), pause: 20 });
  const wireBox = { send: async (frame) => (await wire.heard(Buffer.concat([Buffer.from([0]), frame]).toString('base64url')), true) };
  const s = await phone.through(secret, wireBox);
  await s.call('PING', '');
  const rings = async (ms) => {
    s.events.length = 0;
    const end = Date.now() + ms;
    while (Date.now() < end) {
      wire.say('1');
      await lib.sleep(5);
    }
    return s.events.length;
  };
  assert.ok(await rings(500) > 8);
  while (sent < 5100) await s.call('PING', '');
  const few = await rings(2300);
  assert.ok(few >= 1 && few <= 2, `${few}`);
  await wire.close();
});

test('strangers get no answer, and an unknown session is told to start over', async () => {
  assert.equal(await phone.direct(Buffer.alloc(32, 1), PORT), null);
  const old = await phone.through(secret, box);
  await home.close();
  await start();
  const { messages } = (await (await phone.direct(secret, PORT)).call('GET', `sync?chat=${CHAT}`)).body;
  assert.equal(messages.at(-1).text, 'einmal');
  await box.send(old.frame({ i: 1, m: 'PING' }));
  await lib.sleep(300);
  assert.equal(old.gone, true);
});

test('another phone needs a code, its second half never reaches the server, and the old phone is out', async () => {
  assert.equal(await phone.join(box, 'Fremd'), null);
  const pair = async () => {
    const { code, hash } = codes();
    await call('POST', 'pair/start', { hash }, CLAUDE);
    token = (await call('POST', 'pair/finish', { code: code.slice(0, 6), device: 'Neu' }, '')).body.token;
    box = await phone.mailbox(call);
    return code;
  };
  let code = await pair();
  assert.equal(await phone.join(box, 'Neu', 'AAAAAA'), false);
  const old = secret;
  secret = await phone.join(box, 'Neu', code.slice(6));
  const s = await phone.through(secret, box);
  assert.equal((await s.call('GET', 'status')).body.device.name, 'Neu');
  assert.equal(await phone.direct(old, PORT), null);
  // Each code works once.
  assert.equal(await phone.join(box, 'Neu', code.slice(6)), null);
  box.hear = (frame) => s.take(frame);
  assert.equal((await s.call('POST', 'pair/remove')).status, 200);
  await lib.sleep(600);
  assert.equal(config().home.key, undefined);
  assert.equal(config().home.on, true);
  assert.equal(await phone.direct(secret, PORT), null);
  assert.equal(await phone.join(box, 'Nochmal').catch(() => null), null);
});
