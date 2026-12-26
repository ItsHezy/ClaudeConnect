// One chat on both sides: the phone and the desktop app at the PC.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const folder = mkdtempSync(join(tmpdir(), 'cc-both-'));
Object.assign(process.env, { CLAUDE_CONNECT_CONFIG: join(folder, 'config.json'), CLAUDE_CONNECT_DESKTOP: join(folder, 'desk'), CLAUDE_CONFIG_DIR: join(folder, 'claude') });
const HOOK = fileURLToPath(new URL('../../skill/text-me/hook.mjs', import.meta.url));
const SETTINGS = join(folder, 'claude', 'settings.json');
let lib;
let desk;
let live;
before(async () => {
  for (const d of ['desk', 'claude', 'state']) mkdirSync(join(folder, d));
  writeFileSync(join(folder, 'config.json'), JSON.stringify({ url: 'http://127.0.0.1:9', token: 'x' }));
  lib = await import('../../skill/text-me/lib.mjs');
  desk = await import('../../skill/text-me/desk.mjs');
  live = await import('../../skill/text-me/live.mjs');
});
after(() => rmSync(folder, { recursive: true, force: true }));

const typedHook = () => writeFileSync(SETTINGS, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "$HOME/.claude/skills/text-me/hook.mjs" typed' }] }] } }));
beforeEach(() => {
  for (const d of ['state', 'desk', 'chats']) rmSync(join(folder, d), { recursive: true, force: true });
  for (const d of ['state', 'desk']) mkdirSync(join(folder, d));
  // As if a keeper ran, so that no hook starts one.
  lib.writeKeeper({ id: 'test', pid: process.pid, v: lib.KEEPER_VERSION, at: Date.now(), ready: {} });
  typedHook();
});

/** A chat from the phone, and if `there` its entry in the desktop app. The lib looks at that folder every five seconds only, so each test asks a new process. */
const cli = () => crypto.randomUUID();
function onPhone(more) {
  const own = { sessionId: `pocket_${crypto.randomUUID()}`, cliSessionId: cli(), cwd: folder, title: 'Vom Handy', createdAt: 5, lastActivityAt: 10, model: 'opus', permissionMode: 'plan', ...more };
  lib.saveOwnChat(own);
  return own;
}
function atPc(own, more) {
  const s = { sessionId: `local_${own.cliSessionId}`, cliSessionId: own.cliSessionId, cwd: folder, title: 'Titel am PC', createdAt: 20, lastActivityAt: 30, model: 'opus', permissionMode: 'default', ...more };
  writeFileSync(join(folder, 'desk', `${s.sessionId}.json`), JSON.stringify(s));
  return s;
}
const ask = (code) => {
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', `const lib = await import(${JSON.stringify(new URL('../../skill/text-me/lib.mjs', import.meta.url).href)}); console.log(JSON.stringify(await (async () => { ${code} })() ?? null))`], { encoding: 'utf8' });
  assert.equal(out.stderr, '');
  return JSON.parse(out.stdout);
};
const hook = (mode, input, env) => spawnSync(process.execPath, [HOOK, mode], {
  input: JSON.stringify({ session_id: 's', cwd: folder, transcript_path: join(folder, 't.jsonl'), ...input }), encoding: 'utf8', timeout: 20_000,
  env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', ...env },
});

test('a chat that both sides have is one chat, under the name the phone knows', () => {
  const own = onPhone();
  const other = atPc({ cliSessionId: cli() }, { title: 'Nur am PC' });
  assert.deepEqual(ask('return lib.desktopChats().map((s) => s.sessionId).sort()'), [other.sessionId, own.sessionId].sort());
  const there = atPc(own);
  const chats = ask('lib.pairTwins(); return lib.desktopChats()');
  assert.equal(chats.length, 2);
  const one = chats.find((s) => s.sessionId === own.sessionId);
  assert.deepEqual([one.twin, one.title, one.shownTitle, one.permissionMode, one.lastActivityAt], [there.sessionId, 'Vom Handy', 'Titel am PC', 'plan', 30]);
  assert.equal(lib.ownChat(own.sessionId).twin, there.sessionId);
});

test('what is changed last counts, on whichever side', () => {
  const own = onPhone();
  atPc(own);
  const get = `return lib.desktopChats().find((s) => s.sessionId === '${own.sessionId}')`;
  assert.equal(ask(`lib.pairTwins(); lib.setChat('${own.sessionId}', { permissionMode: 'acceptEdits', title: 'Neu' }); ${get}`).permissionMode, 'acceptEdits');
  assert.equal(ask(get).title, 'Neu');
  atPc(own, { permissionMode: 'auto', title: 'Am PC umbenannt' });
  const now = ask(get);
  assert.deepEqual([now.permissionMode, now.title], ['auto', 'Am PC umbenannt']);
});

test('put away on one side, it is gone from the phone', () => {
  const own = onPhone();
  atPc(own);
  ask('lib.pairTwins()');
  atPc(own, { isArchived: true });
  assert.deepEqual(ask('return lib.desktopChats()'), []);
  atPc(own);
  lib.saveOwnChat({ ...lib.ownChat(own.sessionId), isArchived: true });
  assert.deepEqual(ask('return lib.desktopChats()'), []);
});

test("the process of the desktop app reports under the phone's name, even before the app has the entry", () => {
  const own = onPhone();
  lib.setTwin(`local_${own.cliSessionId}`, own.sessionId);
  const run = hook('idle', { hook_event_name: 'SessionStart', source: 'startup' }, { CLAUDE_CODE_HOST_SESSION_ID: `local_${own.cliSessionId}`, CLAUDE_PID: String(process.pid) });
  assert.equal(run.status, 0);
  assert.equal(lib.readState(own.sessionId, 'proc').pid, String(process.pid));
  assert.ok(!readdirSync(join(folder, 'state')).some((f) => f.startsWith('local_')));
});

test('looking at a chat at the PC does not stop Claude working in it for the phone', () => {
  const own = onPhone();
  lib.setTwin(`local_${own.cliSessionId}`, own.sessionId);
  lib.writeState(own.sessionId, 'host', { pid: String(process.ppid) });
  const turn = { busy: true, at: Date.now() - 60_000 };
  lib.writeState(own.sessionId, 'turn', turn);
  const env = { CLAUDE_CODE_HOST_SESSION_ID: `local_${own.cliSessionId}`, CLAUDE_PID: String(process.pid) };
  hook('idle', { hook_event_name: 'SessionStart', source: 'resume' }, env);
  assert.deepEqual(lib.readState(own.sessionId, 'turn'), turn);
  hook('end', { hook_event_name: 'SessionEnd' }, env);
  assert.deepEqual(lib.readState(own.sessionId, 'turn'), turn);
  assert.equal(lib.isBusy(own.sessionId), true);
});

test('a prompt from the PC goes to the Claude that is at work for the phone, and only then', () => {
  const chat = `local_${cli()}`;
  const env = { CLAUDE_CODE_HOST_SESSION_ID: chat, CLAUDE_PID: String(process.pid) };
  const say = (prompt, more) => hook('typed', { hook_event_name: 'UserPromptSubmit', prompt, ...more }, env);
  assert.equal(say('Hallo').stdout, ''); // Nobody at work: it goes its usual way.
  lib.writeState(chat, 'proc', { pid: String(process.pid), at: Date.now() - 60_000 });
  lib.writeState(chat, 'host', { pid: String(process.ppid) });
  lib.writeState(chat, 'turn', { busy: true, at: Date.now() });
  // The app puts something of its own before the first prompt.
  const blocked = JSON.parse(say('<system-reminder>\nThis conversation is now continuing in the desktop app.\n</system-reminder>\n\nMach es blau').stdout);
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason, /Eingereiht/);
  for (const notice of ['<task-notification>fertig</task-notification>', '<system-reminder>x</system-reminder>', '<system-reminder>x</system-reminder>\n[SYSTEM NOTIFICATION - NOT USER INPUT] y']) {
    assert.equal(say(notice).stdout, ''); // Not typed by a person.
  }
  assert.deepEqual([...lib.typedTexts()].map(([c, texts]) => [c, texts.map((t) => t.text)]), [[chat, ['Mach es blau']]]);
  // The other hook of that prompt must not take the turn.
  hook('busy', { hook_event_name: 'UserPromptSubmit', prompt: 'Mach es blau' }, env);
  assert.equal(lib.readState(chat, 'turn').pid, undefined);
  // Done, but this process began before that and does not know about it.
  lib.writeState(chat, 'turn', { busy: false, at: Date.now() });
  lib.writeState(chat, 'phoned', { at: Date.now() });
  assert.match(say('Und jetzt?').stdout, /block/);
  // A new one has read all of it.
  lib.writeState(chat, 'proc', { pid: String(process.pid), at: Date.now() + 5000 });
  assert.equal(say('Und jetzt?').stdout, '');
});

test('without the entry in the settings, the PC goes on by itself', () => {
  writeFileSync(SETTINGS, '{}');
  const chat = `local_${cli()}`;
  lib.writeState(chat, 'host', { pid: String(process.ppid) });
  lib.writeState(chat, 'turn', { busy: true, at: Date.now() - 60_000 });
  const env = { CLAUDE_CODE_HOST_SESSION_ID: chat, CLAUDE_PID: String(process.pid) };
  hook('busy', { hook_event_name: 'UserPromptSubmit', prompt: 'Mach es blau' }, env);
  assert.equal(lib.readState(chat, 'turn').pid, String(process.pid));
  assert.equal(lib.typedTexts().size, 0);
});

test('the chat in the window is found by its title', () => {
  const chats = [
    { sessionId: 'local_a', title: 'Spiel', lastFocusedAt: 5 }, { sessionId: 'local_b', title: 'Spiel', lastFocusedAt: 9 },
    { sessionId: 'pocket_c', title: 'Handy sagt so', shownTitle: 'PC sagt so', lastFocusedAt: 1 }, { sessionId: 'local_d' },
  ];
  assert.equal(desk.pageOf(chats, 'Spiel — Claude').sessionId, 'local_b');
  assert.equal(desk.pageOf(chats, 'PC sagt so — Claude').sessionId, 'pocket_c');
  assert.equal(desk.pageOf(chats, 'Spielplatz — Claude'), null);
  assert.equal(desk.pageOf(chats, 'Claude'), null);
});

test('a call that only the desktop app gave up on still counts as running', () => {
  const row = (text) => ({ type: 'user', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: text }] } });
  const gone = row("[Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown. Check it.]");
  assert.deepEqual(live.eventsOf(gone, [], { works: true }), []);
  assert.equal(live.eventsOf(gone, [], {})[0].t, 'Abgebrochen');
  assert.equal(live.eventsOf(row('fertig'), [], { works: true })[0].t, 'fertig');
});
