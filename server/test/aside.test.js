import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir, uptime } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const folder = mkdtempSync(join(tmpdir(), 'cc-aside-'));
Object.assign(process.env, { CLAUDE_CONNECT_CONFIG: join(folder, 'config.json'), CLAUDE_CONNECT_DESKTOP: join(folder, 'desk'), TOGETHER_HOME: join(folder, 'rooms') });
const CHAT = 'local_aside-test';
let carryOut;
let lib;
before(async () => {
  mkdirSync(join(folder, 'desk'));
  mkdirSync(join(folder, 'rooms'));
  writeFileSync(join(folder, 'desk', `${CHAT}.json`), JSON.stringify({ sessionId: CHAT, cliSessionId: crypto.randomUUID(), cwd: folder, title: 'T', createdAt: 1, lastActivityAt: 1 }));
  ({ carryOut } = await import('../../skill/text-me/pocket.mjs'));
  lib = await import('../../skill/text-me/lib.mjs');
});
after(() => rmSync(folder, { recursive: true, force: true }));

const keeper = (answer, asked = []) => ({
  asked, program: () => join(folder, 'no-claude-here'), transcript: () => ({ path: join(folder, 'x.jsonl'), cwd: folder }),
  aside: async (chat, request) => (asked.push([chat, request]), answer),
});

test('a side question goes to the open chat, with what was said before it', async () => {
  const k = keeper({ response: 'Grün.' });
  const history = [{ question: 'Wie heißt er?', response: 'Petrolprinz' }, { question: 7 }, null];
  assert.deepEqual(await carryOut({ kind: 'btw', chat: CHAT, text: '  Welche Farbe? ', history }, k), { text: 'Grün.' });
  assert.deepEqual(k.asked, [[CHAT, { subtype: 'side_question', question: 'Welche Farbe?', history: history.slice(0, 1) }]]);
});

test('nothing asked, nothing answered, no such chat: the phone hears why', async () => {
  await assert.rejects(carryOut({ kind: 'btw', chat: CHAT, text: ' ' }, keeper({ response: 'x' })), /keine Frage/);
  await assert.rejects(carryOut({ kind: 'btw', chat: CHAT, text: 'Hm?' }, keeper({ response: null })), /nichts geantwortet/);
  await assert.rejects(carryOut({ kind: 'btw', chat: 'local_unknown-chat', text: 'Hm?' }, keeper({ response: 'x' })), /steht noch nichts/);
  // Not open here, and no Claude Code to open it.
  await assert.rejects(carryOut({ kind: 'btw', chat: CHAT, text: 'Hm?' }, keeper(null)), /nicht starten/);
});

test('a chat counts as waiting in a room only while its process runs', () => {
  const file = join(folder, 'rooms', `${CHAT}.json`);
  assert.equal(lib.inRoom(CHAT), false);
  writeFileSync(file, JSON.stringify({ key: 'k', waiter: process.pid }));
  assert.equal(lib.inRoom(CHAT), true);
  const before = new Date(Date.now() - uptime() * 1000 - 60_000);
  utimesSync(file, before, before);
  assert.equal(lib.inRoom(CHAT), false); // From before the PC started. The number belongs to something else now.
  writeFileSync(file, JSON.stringify({ key: 'k', waiter: 0 }));
  assert.equal(lib.inRoom(CHAT), false);
});
