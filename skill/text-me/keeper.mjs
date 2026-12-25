// Keeps every chat reachable. Runs in the background on the PC, one for all chats. Texts from the phone reach Claude through it as the
// user's own input: it opens the chat without a window, takes it over from the desktop app if need be, follows what Claude does and
// closes the chat again once it has been quiet for a while. A chat that the phone shows is opened before the first text.
// The listeners start it (see ensureKeeper), so nothing has to be installed.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { freemem, homedir, totalmem } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { askFor, DENIED, waitForAnswer } from './ask.mjs';
import { bell } from './bell.mjs';
import { describeUse, siteOf, watch } from './browser.mjs';
import { readable } from './files.mjs';
import { clean, clip, collect, contextOf, isCommand, PHONE_ROW, readRows, spoken, toolName } from './live.mjs';
import { panelOf, tasksOf } from './panel.mjs';
import { carryOut, cleanEnv, mayBypass, windowsOf } from './pocket.mjs';
import * as steps from './steps.mjs';
import {
  api, config, desktopChats, dropState, isAsking, isBusy, isLive, isOpen, isPanelOpen, isWatched, KEEPER_VERSION, keeper, LISTENER_VERSION, note, ownChat,
  pidAlive, pollEvery, Problem, readState, refresh, saveOwnChat, setChat, shared, sleep, stateTime, Unreachable, wakeAllowed, writeInfo, writeKeeper, writeState,
} from './lib.mjs';

const QUIET = Number(process.env.CLAUDE_CONNECT_QUIET) || 30 * 60_000; // Then a chat opened here is closed again.
const MOST = 5; // Open at the same time. More would slow the PC down.
const WARM = 3 * 60_000; // How long a chat stays open that was only looked at.
const SPARE = 1.5 * 1024 ** 3; // Memory that must stay free when a chat is opened ahead of time.
const PATIENCE = process.env.CLAUDE_CONNECT_PATIENCE?.split(',').map(Number) ?? [60_000, 150_000]; // How long the first and the second start of a chat may take.
const OLDEST = 12 * 3_600_000; // Older texts wait for the next one, so nothing starts out of the blue.
const PROJECTS = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');

const NOTE = `The user is in this chat from their phone, through their private Claude Connect app. It runs in the background on their PC without a window.
- They see your text, your tool calls, your step list and the results live, so answer as usual. When a turn ends, your last message also reaches them as a notification.
- Do not repeat your answer with connect.mjs send. Use that only for pictures and files, which they cannot see otherwise.
- When you made a video, picture, PDF or other file for them, name its path in your answer. The app shows a card there that loads it onto the phone.
- Permission prompts, plans and AskUserQuestion reach their phone.
- They follow your work on the list of steps that ${steps.TOOL} shows. Keep one for every request that takes more than one step.
- The browser of the Claude app on their PC is here as ${steps.LOOK} and ${steps.BROWSER}. They can watch and use the same one from their phone, in the side panel under "Browser". For pages they should see or are signed in to, use this one.
- Other tools of the desktop app are missing here.
- After about ${Math.round(QUIET / 60_000)} quiet minutes this session is closed, together with everything it left running in the background. The next text opens it again.`;

const id = randomUUID();
const startedAt = Date.now();
const hosts = new Map(); // Chats opened here, by id.
let dueAt = 0; // 0 when something has changed that the phone should see soon.
const ours = () => keeper()?.id === id;
let desktop = new Map(); // What the PC knows about its chats, by id.
/** Ends the current pause of the loop at the bottom. */
let wake = () => {};
let awake = false; // Something happened while the loop was working.
const nap = (ms) => new Promise((done) => {
  const late = setTimeout(done, ms);
  wake = () => {
    awake = true;
    clearTimeout(late);
    done();
  };
});
const loadChats = () => (desktop = new Map(desktopChats().map((s) => [s.sessionId, s])));

// ---- What can be opened

/** Claude Code finds a transcript only from the folder it belongs to. A chat from the phone has none before its first text. */
function folderOf(s) {
  if (!/^[\w-]{8,80}$/.test(s.cliSessionId ?? '')) return null;
  const found = [s.cwd, s.originCwd].find((cwd) => cwd && existsSync(cwd) && existsSync(transcriptOf(s, cwd)));
  return found ?? (ownChat(s.sessionId) && existsSync(s.cwd) ? s.cwd : null);
}
const transcriptOf = (s, cwd) => join(PROJECTS, cwd.replace(/[^A-Za-z0-9]/g, '-'), `${s.cliSessionId}.jsonl`);
const sizeOf = (path) => statSync(path, { throwIfNoEntry: false })?.size ?? 0;

/** A chat that is open somewhere hears texts itself, even while its listener is between two looks. */
function openElsewhere(chat) {
  const pid = readState(chat, 'proc')?.pid ?? readState(chat, 'live')?.pid;
  if (isLive(readState(chat, 'live'))) return true;
  return pidAlive(pid) && isClaude(pid);
}

const looked = new Map();
/** After a restart of the PC another program may have the number. */
function isClaude(pid) {
  if (process.platform !== 'win32') return true;
  const old = looked.get(pid);
  if (old && Date.now() - old.at < 60_000) return old.yes;
  let yes = true; // Better a late text than two sessions writing into one chat.
  try {
    yes = /claude|node/i.test(execFileSync('tasklist', ['/FI', `PID eq ${Number(pid)}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true }));
  } catch {}
  looked.set(pid, { at: Date.now(), yes });
  return yes;
}

/** The newest Claude Code of the desktop app, because it knows the newest models, or the one in the terminal. */
function program() {
  const base = join(process.env.APPDATA || homedir(), 'Claude', 'claude-code');
  const found = existsSync(base) ? readdirSync(base, { recursive: true }).filter((f) => basename(f) === 'claude.exe') : [];
  const newest = found.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
  if (newest) return join(base, newest);
  const given = process.env.CLAUDE_CODE_EXECPATH;
  if (/claude(\.exe)?$/i.test(given ?? '') && existsSync(given)) return given;
  const home = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return existsSync(home) ? home : 'claude';
}

// ---- Opening a chat

let telling = 0;
let told = Promise.resolve();
/** Texts for the phone wait here while the server cannot be reached. Sending one twice does no harm, because the server knows the cid. */
function tell(chat, text) {
  const cid = randomUUID();
  const end = Date.now() + 6 * 3_600_000;
  telling++;
  // One after the other, so they stay in order.
  return (told = told.then(async () => {
    for (let pause = 2000; ; pause = Math.min(pause * 2, 30_000)) {
      try {
        return void (await api('POST', 'messages', { chat, text, cid }));
      } catch (error) {
        if (!(error instanceof Unreachable) || Date.now() > end) return;
      }
      await sleep(pause);
    }
  }).finally(() => telling--));
}

function start(chat, s, cwd) {
  // The chat keeps the settings the user gave it, including what it may do without asking.
  const mode = s.permissionMode || 'default';
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio',
    existsSync(transcriptOf(s, cwd)) ? '--resume' : '--session-id', s.cliSessionId, '--permission-mode', mode, '--append-system-prompt', NOTE,
    '--mcp-config', steps.CONFIG, '--allowedTools', `${steps.TOOL},${steps.LOOK}`,
    // Only makes this mode selectable, so the user can still switch to it later.
    ...(mayBypass() ? ['--allow-dangerously-skip-permissions'] : []),
    ...(s.model ? ['--model', s.model] : []), ...(s.effort ? ['--effort', s.effort] : []),
    ...JSON.parse(process.env.CLAUDE_CONNECT_TEST_ARGS || '[]'),
  ];
  const child = spawn(program(), args, {
    cwd, env: { ...cleanEnv(), CLAUDE_CODE_HOST_SESSION_ID: chat }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const host = {
    child, answered: false, running: false, startedAt: Date.now(), errors: '', closing: 0, quietAt: Date.now(), asked: new Map(), dialogs: new Map(),
    size: sizeOf(transcriptOf(s, cwd)), cwd,
  };
  hosts.set(chat, host);
  writeState(chat, 'host', { pid: String(child.pid ?? '') });
  child.stdin.on('error', () => {});
  child.stderr.on('data', (d) => (host.errors = (host.errors + d).slice(-2000)));
  child.on('error', (error) => (host.errors = error.message));
  createInterface({ input: child.stdout }).on('line', (line) => heard(chat, host, line));
  write(host, { type: 'control_request', request_id: 'initialize', request: { subtype: 'initialize', sdkMcpServers: [steps.SERVER] } });
  // Something it has started and left running can hold on to its output. It is over all the same.
  child.on('exit', () => setTimeout(() => (child.stdout.destroy(), child.stderr.destroy()), 2000).unref());
  child.on('close', () => {
    host.dialogs.clear();
    if (hosts.has(chat) && hosts.get(chat) !== host) return; // Another start has taken over.
    hosts.delete(chat);
    dropState(chat, 'host');
    if (readState(chat, 'proc')?.pid === String(child.pid)) dropState(chat, 'proc');
    if (readState(chat, 'live')?.pid === String(child.pid)) dropState(chat, 'live');
    if (host.closing) return;
    const inTurn = isBusy(chat);
    dropState(chat, 'turn');
    if (host.texts && !host.answered) tell(chat, `Dieser Chat ließ sich auf dem PC nicht öffnen. ${clip(clean(host.errors), 300)}`.trim());
    else if (inTurn) tell(chat, 'Claude Code ist auf dem PC mittendrin ausgegangen. Schreib einfach weiter, dann geht der Chat wieder auf.');
  });
  return host;
}

const write = (host, value) => host.child.stdin.write(`${JSON.stringify(value)}\n`);

const answerTo = (host, key, response) => write(host, { type: 'control_response', response: { subtype: 'success', request_id: key, response } });

/** Changes something in an open chat without a prompt. */
function control(host, request, patience = 10_000) {
  const key = randomUUID();
  return new Promise((ok, no) => {
    const late = setTimeout(() => {
      host.asked.delete(key);
      no(new Problem('Claude Code hat auf dem PC nicht reagiert.'));
    }, patience);
    host.asked.set(key, (r) => {
      clearTimeout(late);
      host.asked.delete(key);
      if (r.subtype === 'success') ok(r.response ?? {});
      else no(new Problem(`Das hat Claude Code abgelehnt: ${clip(clean(r.error), 200)}`));
    });
    write(host, { type: 'control_request', request_id: key, request });
  });
}

/** Commands only work when they are the whole prompt. Ordinary texts stay together. */
function hand(host, texts) {
  host.command = texts.some(isCommand);
  for (const text of host.command ? texts : [texts.join('\n\n')]) {
    write(host, { type: 'user', uuid: PHONE_ROW + randomUUID().slice(PHONE_ROW.length), message: { role: 'user', content: text } });
  }
}

/** The last words of a turn, as a message with a notification. */
async function answer(chat, host, result) {
  // The long tables that follow in /context are hard to read on a phone.
  const text = host.command ? clip(clean(String(result ?? '').split(/\n#{2,4} /)[0].replace(/^#+ /, '')), 7000) || 'Erledigt.' : spoken(result);
  if (text) await tell(chat, text);
}

/** Questions, plans and permission prompts go to the phone. */
async function relay(chat, host, { request_id: key, request: { tool_name: tool, input = {} } }) {
  const reply = (response) => answerTo(host, key, response);
  if (!['AskUserQuestion', 'ExitPlanMode'].includes(tool)) {
    host.dialogs.set(key, {});
    // A question for every single click would be no help. One counts for the site and this chat, like in the desktop app.
    const site = tool === steps.BROWSER ? await siteOf(input) : null;
    if (site && host.sites?.has(site)) return void (host.dialogs.delete(key) && reply({ behavior: 'allow', updatedInput: input }));
    const ask = askFor(tool, input, host.cwd, true);
    if (site) Object.assign(ask, { tool: 'Browser', title: `Browser auf ${site} benutzen`, body: `${clip(clean(describeUse(input)), 1000)}\n\nDein Ja gilt in diesem Chat für alles, was Claude auf ${site} macht.`, lang: 'text', cut: false });
    const answer = await waitForAnswer(chat, ask, () => !host.dialogs.has(key));
    if (!answer || !host.dialogs.delete(key)) return;
    if (site && answer === 'allow') (host.sites ??= new Set()).add(site);
    reply(answer === 'allow' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: DENIED });
    return;
  }
  const ask = { id: randomUUID(), at: Date.now(), tool: toolName(tool), lang: 'text', body: '', cut: false, notify: true };
  const questions = (input.questions ?? []).map((q) => ({
    question: clip(clean(q.question), 900), header: clean(q.header), multi: Boolean(q.multiSelect),
    options: (q.options ?? []).map((o) => ({ label: String(o.label), text: clean(o.description) })),
  }));
  if (tool === 'AskUserQuestion') Object.assign(ask, { title: questions.map((q) => q.question).join(' ').slice(0, 300), questions });
  else {
    const plan = clean(input.plan);
    Object.assign(ask, { kind: 'plan', title: 'Claude hat einen Plan', body: clip(plan, 6500), lang: 'markdown', cut: plan.length > 6500 });
  }
  host.dialogs.set(key, {
    words: (text) => reply(ask.kind === 'plan'
      ? { behavior: 'deny', message: `The user does not want to start with this plan yet. They wrote:\n\n${text}` }
      : { behavior: 'allow', updatedInput: { ...input, answers: Object.fromEntries((input.questions ?? []).map((q) => [q.question, text])) } }),
  });
  const answer = await waitForAnswer(chat, ask, () => !host.dialogs.has(key));
  if (!answer || !host.dialogs.delete(key)) return;
  if (answer === 'deny') {
    return reply({ behavior: 'deny', message: ask.kind === 'plan'
      ? 'The user does not want to start with this plan yet. Ask what should be different, or wait for their next message.'
      : 'The user closed this question without an answer. Do not ask it again. Go on with what you know, or stop and say what is missing.' });
  }
  if (answer === 'allow') return reply({ behavior: 'allow', updatedInput: input });
  const picked = JSON.parse(answer);
  const answers = Object.fromEntries((input.questions ?? []).map((q, i) => [q.question, picked[questions[i].question] ?? '']));
  reply({ behavior: 'allow', updatedInput: { ...input, answers } });
}

/** Sends what Claude is writing right now, but only while someone is looking. A word goes out once it is complete, so no half key slips through. */
async function show(chat, host) {
  if (host.showing || !ears.on()) return;
  host.showing = true;
  try {
    while (host.words && host.words !== host.shown && isOpen(shared(), chat)) {
      host.shown = host.words;
      const text = clip(clean(host.words.replace(/\S*$/, '')), 7000);
      if (text) await api('POST', 'pc', { say: { chat, text } }, 1);
      await sleep(250);
    }
  } catch {} // The whole text follows anyway.
  host.showing = false;
}

function heard(chat, host, line) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.type === 'control_response') return void host.asked.get(m.response?.request_id)?.(m.response);
  if (m.type === 'control_cancel_request') return void host.dialogs.delete(m.request_id);
  if (m.type === 'control_request') {
    if (m.request?.subtype === 'can_use_tool') relay(chat, host, m).catch(() => {});
    if (m.request?.subtype === 'mcp_message') steps.reply(m.request.message, chat).then((answer) => answerTo(host, m.request_id, { mcp_response: answer }), () => {});
    return;
  }
  if (m.type === 'stream_event') {
    if (m.parent_tool_use_id) return;
    if (m.event?.type === 'content_block_start') host.words = '';
    if (m.event?.delta?.type !== 'text_delta') return;
    host.words += m.event.delta.text;
    return void show(chat, host);
  }
  if (m.type === 'assistant' && !m.parent_tool_use_id) host.words = '';
  if (m.type === 'system' && m.subtype === 'init') {
    host.running = true;
    // A turn can also begin by itself, when something in the background is done.
    if (!isBusy(chat) && !host.closing) writeState(chat, 'turn', { busy: true, at: Date.now() });
    name(chat, host).catch(() => {});
  }
  // The mode also changes without the phone, for example when a plan is accepted.
  if (m.type === 'system' && m.permissionMode && m.permissionMode !== (desktop.get(chat)?.permissionMode || 'default')) {
    setChat(chat, { permissionMode: m.permissionMode });
    loadChats();
  }
  if (m.type !== 'result') return wake();
  host.answered = true;
  host.quietAt = Date.now();
  touch(chat);
  writeState(chat, 'turn', { busy: false, at: Date.now() });
  wake();
  if (host.stopped) return void (host.stopped = false);
  if (!m.is_error) return void answer(chat, host, m.result);
  host.quietAt = 0; // Closed right away, so the next text gets a fresh start.
  if (!host.texts) return; // Only opened ahead of time. Nobody has asked for anything yet.
  tell(chat, `Das hat auf dem PC nicht geklappt: ${clip(clean(m.result || m.errors?.join('\n') || m.subtype), 300)}`);
}

/** A new chat first carries the start of its first text. Like the desktop app, Claude then finds a short name for it. */
async function name(chat, host) {
  const about = host.first;
  if (!about || !ownChat(chat)?.unnamed) return;
  host.first = '';
  const { title } = await control(host, { subtype: 'generate_session_title', description: about, persist: false }, 30_000);
  const own = ownChat(chat); // The user may have renamed it in the meantime.
  if (!own?.unnamed) return;
  saveOwnChat({ ...own, unnamed: undefined, ...(clean(title) ? { title: clip(clean(title), 80) } : {}) });
  loadChats();
  await refresh({ force: true, list: true });
}

/** Keeps chats from the phone in order. The desktop app does this for its own. */
function touch(chat) {
  const own = ownChat(chat);
  if (own) saveOwnChat({ ...own, lastActivityAt: Date.now() });
}

// ---- Texts

const inbox = new Map(); // What waits for each chat, and up to which message we looked.
async function waitingFor(c) {
  const seen = Math.max(c.readClaude, readState(c.id, 'seen')?.id ?? 0);
  const box = inbox.get(c.id) ?? { upTo: 0, texts: [] };
  inbox.set(c.id, box);
  const from = Math.max(seen, box.upTo);
  if (c.last.id > from) {
    const { messages } = await api('GET', `messages?chat=${c.id}&after=${from}`, undefined, 1);
    box.texts.push(...messages.filter((m) => m.from === 'phone' && Date.now() - m.at < OLDEST));
    box.upTo = messages.at(-1)?.id ?? from;
  }
  box.texts = box.texts.filter((m) => m.id > seen);
  return box.texts;
}

/** Room for one more, if need be by closing the chat that has been quiet for longest. One that was only looked at goes first. */
function hasRoom() {
  if ([...hosts.values()].filter((h) => !h.closing).length < MOST) return true;
  const quiet = [...hosts].filter(([chat, h]) => !h.closing && !isBusy(chat)).sort((a, b) => a[1].answered - b[1].answered || a[1].quietAt - b[1].quietAt)[0];
  if (quiet) close(...quiet);
  return Boolean(quiet);
}

/** Opens the chat on the phone's screen before the first text, so the answer starts sooner. Nothing is sent to a model. */
let shownSince = { chat: '', at: 0 };
function warmUp(pc) {
  const chat = pc?.open ?? '';
  if (chat !== shownSince.chat) shownSince = { chat, at: Date.now() };
  if (!chat || !isOpen(pc, chat) || hosts.has(chat) || Date.now() - shownSince.at < 700) return;
  const s = desktop.get(chat);
  const cwd = s && folderOf(s);
  if (!cwd || openElsewhere(chat) || freemem() < SPARE || shownSince.failed === chat || !hasRoom()) return;
  shownSince.failed = chat; // Only one try for each look.
  dropState(chat, 'turn'); // Left by a process that is gone.
  start(chat, s, cwd);
}

const held = new Map(); // Why texts of a chat wait: 'busy' or 'tasks'.
function hold(chat, why) {
  if (held.get(chat) === why) return;
  if (why) held.set(chat, why);
  else held.delete(chat);
  dueAt = 0;
}

/**
 * Ends the process the desktop app has open for a chat, the way the app itself pauses chats that rest: it opens them again when the user
 * writes there. True once it is gone.
 */
async function takeOver(chat) {
  const pid = Number(readState(chat, 'proc')?.pid ?? readState(chat, 'live')?.pid);
  if (!pid) return false;
  const since = stateTime(chat, 'proc') + 5000;
  if (process.platform === 'win32') {
    // Only a Claude Code process that was there when the chat last reported. After a restart, another program may have the number.
    const script = `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p -and $p.Name -eq 'claude.exe' -and ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() -le ${since}) { (Invoke-CimMethod -InputObject $p -MethodName Terminate -Arguments @{ Reason = [uint32]0 }).ReturnValue }`;
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20_000 }).catch(() => {});
  } else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
  for (let i = 0; i < 30 && pidAlive(pid); i++) await sleep(100);
  if (pidAlive(pid)) return false;
  for (const kind of ['proc', 'live', 'turn']) dropState(chat, kind);
  return true;
}

/** Whether a chat that is open in the desktop app can go on here, or why not yet. */
function reasonToWait(chat, s, cwd, urgent) {
  // Terminals have their own way, and so have listeners from before an update.
  if (!chat.startsWith('local_') || (isLive(readState(chat, 'live')) && readState(chat, 'live').v < 7)) return 'other';
  if (urgent) return '';
  if (isBusy(chat)) return 'busy';
  return tasksOf(readRows(transcriptOf(s, cwd), null).rows, true).tasks.some((t) => t.state === 'running') ? 'tasks' : '';
}

const delivering = new Set();
async function deliver(c) {
  const chat = c.id;
  const s = desktop.get(chat);
  let host = hosts.get(chat);
  if (delivering.has(chat) || !c.last || Date.now() - c.last.at > OLDEST || !s || host?.closing || isAsking(chat)) return;
  if (c.last.id <= Math.max(c.readClaude, readState(chat, 'seen')?.id ?? 0)) return hold(chat, '');
  const cwd = folderOf(s);
  if (!cwd) return;
  delivering.add(chat);
  try {
    const texts = await waitingFor(c);
    if (!texts.length) return hold(chat, '');
    const urgent = c.urgent >= texts[0].id;
    // While Claude works, texts wait until it is done, unless the user pressed "send now" or it is their answer to an open question.
    if (host && isBusy(chat) && !urgent && !host.dialogs.size) return;
    if (!host && openElsewhere(chat)) {
      const why = reasonToWait(chat, s, cwd, urgent);
      hold(chat, why === 'other' ? '' : why);
      if (why || !(await takeOver(chat))) return;
    }
    hold(chat, '');
    // Opened ahead of time, but the user has written on the PC since. It would not know about that.
    if (host && !host.texts && sizeOf(transcriptOf(s, cwd)) !== host.size) {
      host.closing = Date.now();
      host.child.kill();
      hosts.delete(chat);
      host = undefined;
    }
    if (!host && !hasRoom()) return;
    const ready = await Promise.all(texts.map(readable));
    const last = texts.at(-1).id;
    writeState(chat, 'seen', { id: last });
    writeState(chat, 'turn', { busy: true, at: Date.now() });
    // With a question or plan on the screen, what they write is their answer to it.
    const open = [...(host?.dialogs ?? [])].find(([, d]) => d.words);
    if (open) {
      host.dialogs.delete(open[0]);
      open[1].words(ready.join('\n\n'));
    } else {
      host ??= start(chat, s, cwd);
      if (!host.texts) Object.assign(host, { first: clip(ready.join('\n\n'), 2000), texts: ready, startedAt: Date.now() });
      hand(host, ready);
    }
    touch(chat);
    wake();
    await api('POST', 'chat', { chat, read: last }).catch(() => {});
  } finally {
    delivering.delete(chat);
  }
}

// ---- What the phone sees of a chat besides its messages

const read = new Map(); // How far each transcript was read, and what the last answer said about model and context.
function lookInto(path) {
  const old = read.get(path);
  let size;
  try {
    ({ size } = statSync(path));
  } catch {
    return {};
  }
  if (old?.size === size) return old;
  // The end is nearly always enough. Reading everything would take long with many chats.
  let part = readRows(path, old?.next ?? null, 500_000);
  if (!old && !contextOf(part.rows)) part = readRows(path, null);
  const last = part.rows.findLast((r) => r.type === 'assistant' && !r.isSidechain && r.message?.model && r.message.model !== '<synthetic>');
  const compacted = part.rows.findLast((r) => r.subtype === 'compact_boundary');
  const used = contextOf(part.rows) || (compacted ? Number(compacted.compactMetadata?.postTokens) || 0 : old?.used ?? 0);
  const now = { size, next: part.next, used, model: last?.message.model ?? old?.model ?? '' };
  read.set(path, now);
  return now;
}

/** The branch without starting git. In a worktree, .git is a file that names the real place. */
function branchOf(folder) {
  for (let at = resolve(folder); ; at = dirname(at)) {
    const git = join(at, '.git');
    if (existsSync(git)) {
      try {
        const dir = statSync(git).isDirectory() ? git : resolve(at, readFileSync(git, 'utf8').match(/^gitdir:\s*(.+)$/m)[1].trim());
        return readFileSync(join(dir, 'HEAD'), 'utf8').match(/^ref: refs\/heads\/(.+)$/m)?.[1].slice(0, 100) ?? '';
      } catch {
        return '';
      }
    }
    if (at === dirname(at)) return '';
  }
}

const bare = (model) => String(model ?? '').replace(/\[\w+\]$/, '');
let windows = new Map(); // Size of the context window by model.
let windowsAt = 0;

let aboutChats = '';
/** Settings, folder and context of every chat, for the next refresh. Tells whether something has changed. */
function lookAround(pc) {
  const about = {};
  const models = new Set();
  for (const c of pc?.chats ?? []) {
    const s = desktop.get(c.id);
    const cwd = s && folderOf(s);
    if (!cwd) continue;
    const seen = lookInto(transcriptOf(s, cwd));
    const model = s.model || seen.model || '';
    if (model) models.add(model);
    about[c.id] = {
      model, effort: String(s.effort ?? ''), mode: s.permissionMode || 'default', folder: cwd, branch: branchOf(cwd), own: Boolean(ownChat(c.id)),
      // `here`: the phone can change its settings. `pc`: it is open in the desktop app. `hold`: why a text waits.
      here: true, pc: !hosts.has(c.id) && openElsewhere(c.id), hold: held.get(c.id) ?? '', used: seen.used ?? 0, max: windows.get(bare(model)) ?? 0,
    };
  }
  const changed = aboutChats !== (aboutChats = JSON.stringify(about));
  if (changed) writeInfo(about);
  const unknown = [...models].filter((m) => !windows.has(bare(m)));
  if (!unknown.length || Date.now() - windowsAt < 10 * 60_000) return changed;
  windowsAt = Date.now();
  windowsOf(program(), unknown).then((found) => (windows = new Map([...windows, ...[...found].map(([m, size]) => [bare(m), size])])), () => {});
  return changed;
}

const OWN = [
  { name: 'compact', text: 'Unterhaltung verdichten und Platz schaffen' },
  { name: 'context', text: 'Zeigt, wie voll die Unterhaltung ist' },
];
const shown = new Map(); // When each panel was last made.

async function showPanels(pc) {
  for (const c of pc?.chats ?? []) {
    if (!isPanelOpen(c) || Date.now() - (shown.get(c.id) ?? 0) < 4000) continue;
    const s = desktop.get(c.id);
    const cwd = s && folderOf(s);
    if (!cwd) continue;
    shown.set(c.id, Date.now());
    const elsewhere = !hosts.has(c.id) && openElsewhere(c.id);
    for (const quick of c.panel.hash ? [false] : [true, false]) {
      const { hash, panel } = await panelOf(s, cwd, transcriptOf(s, cwd), { own: elsewhere ? [] : OWN, open: elsewhere || hosts.has(c.id), quick });
      if (hash !== c.panel.hash) await api('POST', 'pc', { panels: [{ chat: c.id, hash, panel }] }, 1);
    }
  }
}

/** Chats that are open on the PC send their live view themselves. Of the others only what the phone shows is read. */
function collectClosed(pc) {
  let waits = false;
  for (const c of pc?.chats ?? []) {
    if (!isWatched(c) || (!hosts.has(c.id) && isLive(readState(c.id, 'live')))) continue;
    const s = desktop.get(c.id);
    const cwd = s && folderOf(s);
    if (cwd && existsSync(transcriptOf(s, cwd)) && collect(c.id, transcriptOf(s, cwd), c.live)) waits = true;
  }
  return waits;
}

// ---- Orders from the phone, see pocket.mjs

const hands = {
  program,
  /** Whether settings of this chat can be changed from here. */
  controls: (chat) => desktop.has(chat),
  async apply(chat, set) {
    const host = hosts.get(chat);
    if (!host || host.closing) return;
    if (set.model) await control(host, { subtype: 'set_model', model: set.model });
    if (set.effort) await control(host, { subtype: 'apply_flag_settings', settings: { effortLevel: set.effort } });
    if (set.permissionMode) await control(host, { subtype: 'set_permission_mode', mode: set.permissionMode });
  },
  async stop(chat, task) {
    const host = hosts.get(chat);
    if (!host) {
      if (!openElsewhere(chat) || !(task || isBusy(chat))) return;
      if (!chat.startsWith('local_') || !(await takeOver(chat))) throw new Problem('Dieser Chat läuft am PC und lässt sich von hier nicht stoppen.');
      return;
    }
    if (task) return void (await control(host, { subtype: 'stop_task', task_id: task }));
    if (!isBusy(chat)) return;
    if (!host.running) {
      // It has not even started, so it would not hear this.
      dropState(chat, 'turn');
      host.closing = Date.now();
      return void host.child.kill();
    }
    host.stopped = true;
    host.dialogs.clear();
    host.words = '';
    await control(host, { subtype: 'interrupt' });
  },
  health: () => ({
    version: KEEPER_VERSION, since: startedAt, bell: ears.on(), lost: ears.lost().filter((l) => Date.now() - l.at < 24 * 3_600_000 && l.ms > 3000), open: [...hosts.values()].filter((h) => !h.closing).length, free: freemem(), memory: totalmem(),
  }),
  transcript(chat) {
    const s = desktop.get(chat);
    const cwd = s && folderOf(s);
    return cwd && existsSync(transcriptOf(s, cwd)) ? { path: transcriptOf(s, cwd), cwd } : null;
  },
};

const taken = new Set();
async function obey(order) {
  let done;
  try {
    done = { id: order.id, ok: true, result: await carryOut(order, hands) };
  } catch (error) {
    done = { id: order.id, ok: false, error: error instanceof Problem ? error.message : 'Das hat auf dem PC nicht geklappt.' };
  }
  const listed = done.ok && ['new', 'rename', 'archive', 'set'].includes(order.kind);
  if (listed) {
    loadChats();
    dueAt = 0;
  }
  await api('POST', 'pc', { done: [done] }).catch(() => {});
  dueAt = 0;
  if (listed && order.kind !== 'set') await refresh({ force: true, list: true }).catch(() => {});
}

// ---- Closing it again

function close(chat, host) {
  host.closing = Date.now();
  writeState(chat, 'host', { pid: String(host.child.pid), closing: true });
}

/** On a PC under full load, Claude Code sometimes gets stuck before it does anything. A second start then works. */
function startAgain(chat, host) {
  host.closing = Date.now(); // Its end is expected.
  host.child.kill();
  hosts.delete(chat);
  const s = desktop.get(chat);
  const cwd = s && folderOf(s);
  if (host.again || !cwd) {
    dropState(chat, 'turn');
    dropState(chat, 'host');
    return void tell(chat, 'Claude Code startet auf dem PC gerade nicht. Vielleicht ist der PC stark ausgelastet. Schreib nochmal, wenn er wieder Luft hat.');
  }
  const next = start(chat, s, cwd);
  Object.assign(next, { first: host.first, texts: host.texts, again: true });
  hand(next, host.texts);
}

function tidy() {
  for (const [chat, host] of [...hosts]) {
    if (!host.running && !host.answered && !host.closing && host.texts && Date.now() - host.startedAt > PATIENCE[host.again ? 1 : 0]) {
      startAgain(chat, host);
      continue;
    }
    if (host.closing) {
      if (!host.ended) {
        host.ended = true;
        host.child.stdin.end();
      } else if (Date.now() - host.closing > 8000) host.child.kill();
      continue;
    }
    if (isBusy(chat) || (host.texts && !host.answered)) {
      host.quietAt = Date.now();
      continue;
    }
    // Opened on the PC in the meantime: that one takes over.
    const live = readState(chat, 'live');
    const moved = isLive(live) && live.pid !== String(host.child.pid);
    // Only looked at, and the user has moved on.
    if (!host.texts && isOpen(shared(), chat)) host.quietAt = Date.now();
    if (moved || !wakeAllowed() || Date.now() - host.quietAt >= (host.texts ? QUIET : WARM)) close(chat, host);
  }
}

// ---- The loop

config();
let beatAt = 0;
let drawing = null;
let waited = false; // Whether the last round had events to send.
let rung = true;
const ears = bell(() => {
  rung = true;
  wake();
}, { onWord: ({ look }) => look && ours() && wakeAllowed() && watch(look) });
writeKeeper({ id, pid: process.pid, v: KEEPER_VERSION, at: Date.now(), ready: {} });

/** Whether the phone wants something it has not said before. Then a call was missed. */
const hasNews = (now, before) => {
  const old = new Map(before?.chats?.map((c) => [c.id, c]));
  return (now?.open ?? '') !== (before?.open ?? '') || Boolean(now?.todo?.some((o) => !before?.todo?.some((b) => b.id === o.id))) || Boolean(now?.chats?.some((c) => {
    const was = old.get(c.id);
    return (c.urgent ?? 0) > (was?.urgent ?? 0) || (c.last?.from === 'phone' && c.last.id > (was?.last?.id ?? 0));
  }));
};

// A slip in one place must not end every chat that is open here.
for (const kind of ['uncaughtException', 'unhandledRejection']) process.on(kind, (error) => note(`${kind}: ${error?.stack ?? error}`.replace(/\s+/g, ' ')));

while (ours() || hosts.size || telling) {
  let quick = false;
  try {
    tidy();
    if (ours() && !wakeAllowed() && !hosts.size) break;
    if (ours() && wakeAllowed()) {
      let pc = shared();
      const looking = Date.now() - (pc?.phoneAt ?? 0) < 60_000;
      quick = looking && hosts.has(pc.open) && isBusy(pc.open);
      if (Date.now() - beatAt > (looking ? 3000 : 15_000) || !dueAt) {
        loadChats();
        dueAt = beatAt = Date.now();
        const ready = {};
        for (const c of pc?.chats ?? []) {
          const s = desktop.get(c.id);
          if (hosts.has(c.id) || (s && folderOf(s))) {
            ready[c.id] = isBusy(c.id) && (hosts.has(c.id) || pidAlive(readState(c.id, 'proc')?.pid)) ? 'busy' : 'ready';
          }
        }
        writeKeeper({ id, pid: process.pid, v: KEEPER_VERSION, at: Date.now(), ready });
        if (lookAround(pc) && looking) rung = true;
      }
      const waits = collectClosed(pc);
      // Someone who has just opened a chat should not wait for the next round.
      const first = waits && !waited;
      waited = waits;
      const age = Date.now() - (pc?.at ?? 0);
      const changed = [...hosts.keys()].some((chat) => (pc?.states?.[chat] === 'busy') !== isBusy(chat));
      if (rung || first || changed || age > Math.min(waits ? (looking ? 300 : 1500) : Infinity, pollEvery(pc))) {
        const before = !rung && ears.on() && !pc?.failed && age > 5000 ? pc : null;
        const since = Date.now();
        rung = false;
        // A line that nobody has used for a while may be dead. While someone looks, that must show soon.
        const { echo } = (await refresh({ bell: ears.on(), force: true, echo: ears.doubt(looking ? 8000 : 100_000) })) ?? {};
        if (echo) ears.prove(since);
        pc = shared();
        if (before && hasNews(pc, before)) ears.again('Ruf verpasst');
      }
      warmUp(pc);
      for (const order of pc?.todo ?? []) {
        if (taken.has(order.id)) continue;
        taken.add(order.id);
        obey(order); // Not awaited: some take seconds, and texts must not wait for them.
      }
      // Not awaited either: git can be slow.
      if (!drawing) drawing = showPanels(pc).catch(() => {}).finally(() => (drawing = null));
      for (const c of pc?.chats ?? []) deliver(c).catch(() => {});
    }
  } catch {
    // Offline or a file in use. The next round tries again.
    await sleep(500);
  }
  // One that has been replaced hears the phone as well, but it is no longer the one to answer. It only waits for its chats to end.
  if (rung && ours()) continue;
  rung = false;
  if (!awake) await nap(quick ? 200 : 700);
  awake = false;
  await sleep(30);
}
process.exit();
