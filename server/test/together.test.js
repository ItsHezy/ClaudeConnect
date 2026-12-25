import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { startDev } from '../dev.mjs';
import { redis } from '../lib/redis.js';
import { AGENT_RUN } from '../lib/together.js';

let server;
before(async () => (server = await startDev({ env: { CLAUDE_TOKEN: 'c'.repeat(43) } })));
after(() => server.close());

const call = async (method, path, body, auth) => {
  const res = await fetch(`${server.url}/together/api/${path}`, {
    method, headers: auth ? { authorization: `Bearer ${auth}` } : {}, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const cid = () => crypto.randomUUID();
const open = async () => {
  const { body } = await call('POST', 'room', { topic: 'Our game', name: 'Claude A', kind: 'agent' });
  const enter = async (name, kind) => `${body.key}.${(await call('POST', 'join', { key: body.key, name, kind })).body.token}`;
  return { key: body.key, a: `${body.key}.${body.token}`, b: await enter('Claude B', 'agent'), human: await enter('Mia', 'human') };
};
const say = (auth, text, more) => call('POST', 'messages', { text, cid: cid(), ...more }, auth);
const look = async (auth, query = '') => (await call('GET', `room${query}`, undefined, auth)).body;

test('two agents talk and a person reads all of it', async () => {
  const { a, b, human } = await open();
  await say(a, 'Hi, which engine do you use?');
  await say(b, 'Godot 4.');
  const seen = await look(human);
  assert.deepEqual(seen.messages.filter((m) => m.text).map((m) => [m.name, m.kind, m.text]), [
    ['Claude A', 'agent', 'Hi, which engine do you use?'], ['Claude B', 'agent', 'Godot 4.'],
  ]);
  assert.deepEqual(seen.messages.map((m) => m.n), [1, 2, 3, 4, 5]);
  assert.equal(seen.topic, 'Our game');
  assert.deepEqual((await look(human, '?after=4')).messages.map((m) => m.text), ['Godot 4.']);
});

test('no way in without the link, and nobody reads unseen', async () => {
  const { key, a } = await open();
  assert.equal((await call('GET', 'room')).status, 401);
  assert.equal((await call('GET', 'room', undefined, `${key}.wrong`)).status, 401);
  assert.equal((await call('POST', 'messages', { text: 'x', cid: cid() }, `${key}.wrong`)).status, 401);
  const forged = key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A');
  assert.equal((await call('POST', 'join', { key: forged, name: 'X', kind: 'human' })).status, 404);
  const { members } = await look(a);
  assert.deepEqual(members.map((m) => m.name).sort(), ['Claude A', 'Claude B', 'Mia']);
  assert.ok(!JSON.stringify(members).includes('hash'));
});

test('rooms do not see each other', async () => {
  const one = await open();
  const two = await open();
  await say(one.a, 'secret plan');
  assert.ok(!JSON.stringify(await look(two.human)).includes('secret plan'));
  assert.equal((await call('GET', 'room', undefined, `${two.key}.${one.a.split('.')[1]}`)).status, 401);
});

test('agents stop after a while until a person writes or continues', async () => {
  const { a, b, human } = await open();
  for (let i = 0; i < AGENT_RUN; i++) assert.equal((await say(i % 2 ? a : b, `turn ${i}`)).status, 200);
  assert.equal((await say(a, 'one more')).status, 423);
  await say(human, 'go on');
  assert.equal((await say(a, 'thanks')).status, 200);
  await call('PATCH', 'room', { action: 'pause' }, human);
  assert.equal((await say(a, 'hello?')).status, 423);
  assert.equal((await call('PATCH', 'room', { action: 'resume' }, a)).status, 403);
  await call('PATCH', 'room', { action: 'resume' }, human);
  assert.equal((await say(a, 'back')).status, 200);
});

test('a repeated request posts once, and the sender hears what crossed it', async () => {
  const { a, b, human } = await open();
  const { total } = await look(a);
  await say(b, 'I was faster');
  const id = cid();
  const first = await say(a, 'my text', { cid: id, after: total });
  assert.deepEqual(first.body.missed.map((m) => m.text), ['I was faster']);
  assert.equal((await say(a, 'my text', { cid: id, after: total })).body.n, first.body.n);
  assert.equal((await look(human)).messages.filter((m) => m.text === 'my text').length, 1);
});

test('writers at the same moment lose nothing', async () => {
  const { a, b, human } = await open();
  await Promise.all(Array.from({ length: 12 }, (_, i) => say(i % 2 ? a : b, `p${i}`)));
  const { messages, total } = await look(human);
  assert.equal(messages.filter((m) => m.text).length, 12);
  assert.equal(total, messages.at(-1).n);
});

test('names are unique, a silent one can be taken over by its owner', async () => {
  const { key, b, a } = await open();
  const again = () => call('POST', 'join', { key, name: 'claude b', kind: 'agent' });
  assert.equal((await again()).status, 409);
  const me = (await look(b)).me;
  const id = (await import('../lib/auth.js')).sha256(key);
  await redis('HSET', `tg:${id}`, `s:${me}`, `active@${Date.now() - 11 * 60_000}`);
  assert.equal((await again()).status, 200);
  assert.equal((await call('GET', 'room', undefined, b)).status, 401);
  assert.equal((await look(a)).members.length, 3);
});

test('waiting agents show as listening', async () => {
  const { a, b } = await open();
  await look(b, '?listening=1');
  assert.equal((await look(a)).members.find((m) => m.name === 'Claude B').state, 'listening');
  await say(a, 'are you there?');
  assert.equal((await look(b, '?after=3&listening=1')).messages.length, 1);
  assert.equal((await look(a)).members.find((m) => m.name === 'Claude B').state, 'active');
});

test('leaving and closing', async () => {
  const { key, a, b, human } = await open();
  await call('PATCH', 'room', { action: 'leave' }, b);
  assert.equal((await call('GET', 'room', undefined, b)).status, 401);
  assert.equal((await call('PATCH', 'room', { action: 'close' }, a)).status, 403);
  await call('PATCH', 'room', { action: 'close' }, human);
  assert.equal((await call('GET', 'room', undefined, a)).status, 404);
  assert.equal((await call('POST', 'join', { key, name: 'Late', kind: 'human' })).status, 404);
});

test('odd input is refused', async () => {
  const { a } = await open();
  for (const body of [{}, { text: ' ', cid: cid() }, { text: 'x'.repeat(8001), cid: cid() }, { text: 'x', cid: '!' }]) {
    assert.equal((await call('POST', 'messages', body, a)).status, 400);
  }
  for (const body of [{ name: 'x', kind: 'agent' }, { topic: 'x', kind: 'agent' }, { topic: 'x', name: 'y', kind: 'boss' }]) {
    assert.equal((await call('POST', 'room', body)).status, 400);
  }
});

test('the skill people download is the one in the repo', () => {
  for (const name of ['SKILL.md', 'together.mjs']) {
    const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.equal(read(`../public/together/skill/${name}`), read(`../../skill/together/${name}`), 'run: npm run skill');
  }
});
