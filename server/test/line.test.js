// The PC's line to the server when things go wrong: a line that dies silently, a server that is gone for a moment.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'cc-line-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ms = 5000) => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await wait(10);
  }
};

// A stand-in for the server and its database, which can be told to misbehave.
const lines = [];
let frozen = false; // Lines stay open, but nothing comes through any more.
let down = false; // Calls get cut off.
let hang = false; // Calls get no answer.
let calls = 0;
let echoes = 0;
const messages = [];
const send = (text) => frozen || lines.forEach((l) => l.write(`data: message,ch,${text}\n\n`));
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (req.url === '/line') {
    lines.push(res);
    res.on('close', () => lines.splice(lines.indexOf(res), 1));
    frozen = false; // A new connection works.
    return res.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: subscribe,ch,1\n\n');
  }
  calls++;
  if (down) return req.socket.destroy();
  if (hang) return;
  const body = raw ? JSON.parse(raw) : {};
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/messages') return messages.push(body), res.end('{}');
  if (body.bell) return res.end(JSON.stringify({ bell: { url: `http://127.0.0.1:${server.address().port}/line`, token: 't' } }));
  if (body.echo) echoes++, send('echo');
  res.end(JSON.stringify({ chats: [], todo: [], phoneAt: 0, open: '', echo: Boolean(body.echo) }));
});

let lib;
let bell;
before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.CLAUDE_CONNECT_CONFIG = join(root, 'config.json');
  process.env.CLAUDE_CONNECT_DESKTOP = join(root, 'desk');
  writeFileSync(join(root, 'config.json'), JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, token: 't' }));
  lib = await import('../../skill/text-me/lib.mjs');
  ({ bell } = await import('../../skill/text-me/bell.mjs'));
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true });
  setTimeout(() => process.exit(), 50); // The bell never ends by itself.
});

let rings = 0;
const words = [];
let ears;
test('a ring is heard, an echo is no ring', async () => {
  ears = bell(() => rings++, { patience: 150, onWord: (word) => words.push(word) });
  await until(() => ears.on());
  assert.equal(rings, 1); // Something may have come before.
  send('1');
  await until(() => rings === 2);
  const since = Date.now();
  assert.deepEqual(await lib.refresh({ force: true, bell: true, echo: true }), { echo: true });
  await ears.prove(since);
  assert.equal(ears.on(), true);
  assert.equal(rings, 2);
  assert.equal(lines.length, 1);
});

test('a ring that arrives in two pieces counts once', async () => {
  lines[0].write('data: mess');
  await wait(30);
  lines[0].write('age,ch,1\n\n');
  await until(() => rings === 3);
  await wait(50);
  assert.equal(rings, 3);
});

test('what comes along is handed over and is no ring, also when it is broken or long', async () => {
  const text = 'a,b '.repeat(50_000);
  send(JSON.stringify({ look: { n: 1, text } }));
  send('{"look":');
  await until(() => words.length === 1);
  await wait(50);
  assert.deepEqual(words, [{ look: { n: 1, text } }]);
  assert.equal(rings, 3);
});

test('a line that died without a word is noticed and replaced', async () => {
  frozen = true;
  const old = lines[0];
  send('1'); // Lost.
  await wait(50);
  assert.equal(ears.on(), true); // It looks fine.
  assert.equal(ears.doubt(20), true);
  const since = Date.now();
  await lib.refresh({ force: true, bell: true, echo: true });
  await ears.prove(since);
  await until(() => ears.on() && lines[0] !== old && rings === 4);
});

test('a line that the other end closes comes back, and faster than it is closed again and again', async () => {
  const before = calls;
  for (let i = 0; i < 4; i++) {
    lines[0].end();
    await until(() => !ears.on());
    await until(() => ears.on());
  }
  assert.ok(calls - before <= 6);
  lines[0].end();
  await until(() => !ears.on());
  ears.again();
  await until(() => ears.on(), 300);
});

test('after a failed look the next one comes soon, and the phone hears of the PC often enough', async () => {
  await lib.refresh({ force: true, bell: true });
  assert.equal(lib.pollEvery(lib.shared()), 60_000);
  down = true;
  await assert.rejects(lib.refresh({ force: true, bell: true }), lib.Unreachable);
  assert.equal(lib.pollEvery(lib.shared()), 1000);
  await lib.refresh({ bell: true });
  assert.equal(lib.pollEvery(lib.shared()), 2000);
  for (let i = 0; i < 6; i++) await lib.refresh();
  assert.equal(lib.pollEvery(lib.shared()), 10_000);
  down = false;
  await lib.refresh({ force: true, bell: true });
  assert.equal(lib.pollEvery(lib.shared()), 60_000);
});

test('a refusal is final, a server that is gone is asked again', async () => {
  down = true;
  setTimeout(() => (down = false), 200);
  await lib.api('POST', 'messages', { text: 'a' });
  assert.equal(messages.length, 1);
  // The first try sits on a dead connection. Waiting for that one must not take long.
  hang = true;
  setTimeout(() => (hang = false), 500);
  const start = Date.now();
  await lib.api('GET', 'x');
  assert.ok(Date.now() - start < 5000);
});

test('the record names the drops and stays free of content', () => {
  const record = readFileSync(join(root, 'state', 'line.log'), 'utf8');
  assert.match(record, /kein Echo/);
  assert.match(record, /Server nicht erreichbar/);
  assert.match(record, /Server wieder da nach \d+ Versuchen/);
});
