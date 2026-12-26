// Shared by the commands and the background listeners: server access and local state.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, watch as watchFiles, writeFileSync,
} from 'node:fs';
import { homedir, uptime } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONFIG = process.env.CLAUDE_CONNECT_CONFIG || join(homedir(), '.claude-connect', 'config.json');
const STATE = join(dirname(CONFIG), 'state');
const SHARED = join(STATE, 'pc.json');
const LOCK = join(STATE, 'pc.lock');
const INFO = join(STATE, 'info.json');
// Where the Claude desktop app keeps its chat list.
const DESKTOP = process.env.CLAUDE_CONNECT_DESKTOP || join(process.env.APPDATA || homedir(), 'Claude', 'claude-code-sessions');

/** The desktop app's id survives /clear and resume, so it is preferred over the CLI's session id. */
const validId = (id) => (/^[\w-]{8,80}$/.test(id ?? '') ? id : null);
// A chat from the phone has an entry in the desktop app as well, its twin. It stays one chat under the name the phone knows. By twin: that name.
const TWINS = join(STATE, 'twins.json');
const oneOf = (id) => (id?.startsWith('local_') ? readJson(TWINS)?.[id] ?? id : id);
export const chatOf = (sessionId) => oneOf(validId(process.env.CLAUDE_CODE_HOST_SESSION_ID) ?? validId(sessionId));

const readBefore = new Map(); // By file. Most files are looked at far more often than they change.
export const CHAT = chatOf(process.env.CLAUDE_CODE_SESSION_ID);

export class Problem extends Error {}
/** Nobody answered. The same thing may work later. */
export class Unreachable extends Problem {}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function config() {
  const parsed = readJson(CONFIG);
  if (!parsed) throw new Problem(`Claude Connect is not set up: cannot read ${CONFIG}`);
  if (!parsed.token || !(parsed.url || parsed.home?.on)) throw new Problem(`${CONFIG} needs "token", and "url" unless this PC is the server`);
  return parsed;
}

export function saveConfig(changes) {
  const next = `${CONFIG}.${process.pid}`;
  writeFileSync(next, JSON.stringify({ ...config(), ...changes }, null, 2));
  renameSync(next, CONFIG);
}

// Once a phone with the app from version 3 has joined, the keeper on this PC is the server (home.mjs). Where to ask it, and by whom it runs:
const INSIDE = join(STATE, 'home.json');
export const isHome = () => Boolean(readJson(CONFIG)?.home?.on);
export function saveInside(value) {
  if (value) writeJson(INSIDE, value);
  else if (readJson(INSIDE)?.pid === process.pid) rmSync(INSIDE, { force: true });
}
/** The keeper has the port that phones knock on. Another program could have been faster. */
export const saveDoor = (door) => readJson(INSIDE)?.pid === process.pid && writeJson(INSIDE, { ...readJson(INSIDE), door });
export const isDoorOpen = () => {
  const inside = readJson(INSIDE);
  return Boolean(inside?.door) && pidAlive(inside.pid);
};
/** The open pairing code, or rather the half of it that the server does not know. */
const PAIRING = join(STATE, 'pairing.json');
export const readPairing = () => readJson(PAIRING);
export const writePairing = (value) => (value ? writeJson(PAIRING, value) : rmSync(PAIRING, { force: true }));

/** Whether the phone is connected straight to this PC, so that what goes there costs nothing. The keeper knows. */
export const line = { isShort: () => false };

let direct = null;
/** The keeper is the server itself, so it needs no connection. */
export const setDirect = (call) => (direct = call);

/** Where to ask. `web`: the server on the web, wherever the chats are. */
function address(web) {
  const { url, home } = config();
  if (web || !home?.on) return url.replace(/\/+$/, '');
  const inside = readJson(INSIDE);
  if (inside && pidAlive(inside.pid)) return `http://127.0.0.1:${inside.port}`;
  ensureKeeper();
  throw new Error('the keeper is not running');
}

async function request(method, path, { headers, body, timeout, tries = 4, web = false }, read) {
  if (direct && !web) {
    const res = await direct(method, path, { headers, body });
    if (res.ok) return read(res);
    const reason = (await res.json().catch(() => null))?.error;
    throw res.status < 500 ? new Problem(reason) : new Unreachable(`The database had a problem: ${reason}`);
  }
  const { token } = config();
  for (let attempt = 1; ; attempt++) {
    let reason;
    // An answer takes a moment. A first try that hears nothing most likely sits on a dead connection, and the next one gets a new one.
    const patience = timeout ?? (attempt < tries ? 4000 : 9000) + Math.round((body?.length ?? 0) / 50);
    try {
      const res = await fetch(`${address(web)}/api/${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...headers },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(patience),
      });
      if (res.ok) return await read(res);
      reason = (await res.json().catch(() => null))?.error || `server answered ${res.status}`;
      if (res.status < 500 && res.status !== 429) throw new Problem(reason);
    } catch (error) {
      if (error instanceof Problem) throw error;
      reason ??= error.cause?.code || error.message;
    }
    if (attempt >= tries) throw new Unreachable(`Could not reach the server: ${reason}`);
    await sleep([300, 1500, 4000][attempt - 1] ?? 4000);
  }
}

export const api = (method, path, body, tries) =>
  request(method, path, { headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body), tries }, (res) => res.json());

/** The server on the web. It only helps phone and PC to find each other once the chats are on this PC, and most people have none. */
export const hasCloud = () => Boolean(config().url);
export async function cloud(method, path, body, tries) {
  if (!hasCloud()) throw new Problem('Claude Connect runs without a server on the web here');
  return request(method, path, { headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body), tries, web: true }, (res) => res.json());
}

/** Raw bytes of a picture or file, up (PUT) or down (GET). */
export const transfer = (method, path, bytes) =>
  request(method, path, { headers: { 'content-type': 'application/octet-stream' }, body: bytes, timeout: 90_000, tries: 3 },
    async (res) => Buffer.from(await res.arrayBuffer()));

// ---- Local state: one small JSON file per chat and purpose, written whole and swapped in.

/** Whoever gets something from here must not change it. */
function readJson(file) {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat) return readBefore.delete(file), null;
  const old = readBefore.get(file);
  if (old?.at === stat.mtimeMs && old.size === stat.size && old.ino === stat.ino) return old.value;
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    // A file that changed a moment ago can change again within the same tick of the clock.
    if (Date.now() - stat.mtimeMs > 50) readBefore.set(file, { at: stat.mtimeMs, size: stat.size, ino: stat.ino, value });
    return value;
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  mkdirSync(STATE, { recursive: true });
  const next = `${file}.${process.pid}`;
  writeFileSync(next, JSON.stringify(value));
  for (let i = 0; ; i++) {
    try {
      return renameSync(next, file);
    } catch (error) {
      // Windows refuses while another process has the file open for a moment.
      if (i >= 20) {
        rmSync(next, { force: true });
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

/** Keeps a short record of when the connection was gone, to find out later why. Nothing about chats goes in here. */
const RECORD = join(STATE, 'line.log');
export function note(text) {
  try {
    mkdirSync(STATE, { recursive: true });
    if ((statSync(RECORD, { throwIfNoEntry: false })?.size ?? 0) > 200_000) writeFileSync(RECORD, readFileSync(RECORD, 'utf8').slice(-100_000));
    appendFileSync(RECORD, `${new Date().toISOString()} ${String(text).slice(0, 300)}\n`);
  } catch {}
}

const stateFile = (chat, kind) => join(STATE, `${chat}.${kind}.json`);
export const readState = (chat, kind) => readJson(stateFile(chat, kind));
export const writeState = (chat, kind, value) => writeJson(stateFile(chat, kind), value);
/** When a state was last written. */
export const stateTime = (chat, kind) => statSync(stateFile(chat, kind), { throwIfNoEntry: false })?.mtimeMs ?? 0;
export const dropState = (chat, kind) => rmSync(stateFile(chat, kind), { force: true });

const isFresh = (entry, ms) => Date.now() - (entry?.at ?? 0) < ms;
/** Open chats of the desktop app only say once that they are there, and the keeper sees whether their process still runs. Others report again and again. */
export const isLive = (entry) => (entry?.still ? entry.at > Date.now() - uptime() * 1000 && pidAlive(entry.pid) : isFresh(entry, 45_000));
export const isAsking = (chat) => isFresh(readState(chat, 'asking'), 15_000);
/** Claude Code tells its hooks which process they belong to. */
export const sessionAlive = () => !Number(process.env.CLAUDE_PID) || pidAlive(process.env.CLAUDE_PID);
export function pidAlive(pid) {
  if (!Number(pid)) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}
/** When the phone should speak up about what somebody started at the PC: 'away' (nobody is there), 'always' or 'never'. */
const PREFS = join(STATE, 'prefs.json');
export const wanted = () => readJson(PREFS)?.done ?? 'away';
export const savePrefs = (value) => writeJson(PREFS, { ...readJson(PREFS), ...value });
export const writeInfo = (value) => writeJson(INFO, value);
export const isBusy = (chat) => Boolean(readState(chat, 'turn')?.busy) && !isAsking(chat);
/** Whether the keeper has this chat open in a process of its own, other than `pid`. */
export function isHosted(chat, pid) {
  const host = readState(chat, 'host');
  return Boolean(host) && !host.closing && host.pid !== pid && pidAlive(host.pid);
}
/** Whether the process `pid` at the PC does not know all of the chat: Claude works on something from the phone, or has done so since that process began. */
export function isBehind(chat, pid) {
  const turn = readState(chat, 'turn');
  if (isHosted(chat, pid) && turn?.busy && turn.pid !== pid) return true;
  const proc = readState(chat, 'proc');
  return proc?.pid === pid && (readState(chat, 'phoned')?.at ?? 0) > (proc.at ?? Infinity) - 2000;
}
/** What somebody typed at the PC while Claude was at work on something from the phone, see hook.mjs. By chat, oldest first. */
export function typedTexts() {
  const found = new Map();
  for (const name of existsSync(STATE) ? readdirSync(STATE) : []) {
    const [, chat, kind] = name.match(/^([\w-]+)\.(typed-[\w-]+)\.json$/) ?? [];
    const entry = chat && readState(chat, kind);
    if (entry) found.set(chat, [...(found.get(chat) ?? []), { kind, ...entry }].sort((a, b) => a.at - b.at));
  }
  return found;
}
/** Whether Claude waits in this chat for messages from a Together room (see the skill together). A process with that number from before a restart is another one. */
export function inRoom(chat) {
  const path = join(process.env.TOGETHER_HOME || join(homedir(), '.claude-together'), `${chat}.json`);
  const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return at > Date.now() - uptime() * 1000 && pidAlive(readJson(path)?.waiter);
}

// ---- The keeper opens closed chats when a text arrives, see keeper.mjs.

export const KEEPER_VERSION = 11; // Raise it when a keeper that still runs the old code should be replaced.
export const LISTENER_VERSION = 10; // The same for the listeners of open chats, see hook.mjs.
/**
 * Listeners from before version 3 only know the server on the web and would go on reporting there. Another id in their state ends them.
 * The keeper follows chats of the desktop app itself. A terminal gets a new listener with its next turn.
 */
export function retireListeners() {
  for (const name of readdirSync(STATE)) {
    const chat = name.match(/^(.+)\.live\.json$/)?.[1];
    const live = chat && readState(chat, 'live');
    if (!live || !(live.v < LISTENER_VERSION) || !isLive(live)) continue;
    if (/^(local|pocket)_/.test(chat)) writeState(chat, 'live', { ...live, id: 'retired', v: LISTENER_VERSION, at: Date.now(), still: true });
    else dropState(chat, 'live');
  }
}
const KEEPER = join(STATE, 'keeper.json');
const NO_WAKE = join(dirname(CONFIG), 'no-wake');
export const keeper = () => readJson(KEEPER);
export const writeKeeper = (value) => writeJson(KEEPER, value);
export const wakeAllowed = () => !existsSync(NO_WAKE);
export function allowWake(on) {
  if (on) rmSync(NO_WAKE, { force: true });
  else writeFileSync(NO_WAKE, '');
}

/** Texts for chats of the desktop app go through the keeper, which gives them to Claude as the user's own input. */
export const keeperServes = (chat) => {
  const now = keeper();
  return /^(local|pocket)_/.test(chat) && wakeAllowed() && isLive(now) && now.v >= 4;
};

/** It also reports for all chats, so no other process has to. */
export const keeperFollows = () => {
  const now = keeper();
  return isLive(now) && now.v >= 8 && now.pid !== process.pid && pidAlive(now.pid);
};

export function ensureKeeper() {
  const now = keeper();
  // As the server it is needed even if it may not open chats.
  if ((!wakeAllowed() && !isHome()) || (isLive(now) && pidAlive(now.pid) && now.v >= KEEPER_VERSION)) return;
  spawn(process.execPath, [fileURLToPath(new URL('keeper.mjs', import.meta.url))], {
    cwd: homedir(), detached: true, stdio: 'ignore', windowsHide: true,
  }).unref();
}

/** The newest Claude Code of the desktop app, because it knows the newest models, or the one in the terminal. */
export function program() {
  const base = join(process.env.APPDATA || homedir(), 'Claude', 'claude-code');
  const found = existsSync(base) ? readdirSync(base, { recursive: true }).filter((f) => basename(f) === 'claude.exe') : [];
  const newest = found.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
  if (newest) return join(base, newest);
  const given = process.env.CLAUDE_CODE_EXECPATH;
  if (/claude(\.exe)?$/i.test(given ?? '') && existsSync(given)) return given;
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const inPath = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  // npm puts only a script into the path, which cannot be started without a shell. The program lies next to it.
  const places = [join(homedir(), '.local', 'bin', name), ...inPath.map((p) => join(p, name)), ...inPath.map((p) => join(p, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', name))];
  return places.find((p) => existsSync(p)) ?? 'claude';
}

// ---- One server connection for all chats on this PC. Whoever finds it due does the poll.

let kept = null; // The keeper's newest answer. It is not written every time, because that would be work for nobody.
export const shared = () => {
  const stored = readJson(SHARED);
  return kept && kept.at >= (stored?.at ?? 0) ? kept : stored;
};
const lately = { text: '', at: 0 };
function saveShared(next, lazy) {
  if (lazy) {
    kept = next;
    const text = JSON.stringify({ ...next, at: 0, bell: 0, phoneAt: 0 });
    if (text === lately.text && Date.now() - lately.at < 10_000) return;
    Object.assign(lately, { text, at: Date.now() });
  }
  writeJson(SHARED, next);
}
/** The user has this chat's live view open right now. */
export const isWatched = (info) => Boolean(info?.live?.on) && Date.now() - info.live.watch < 90_000;
/** The user has this chat's side panel open right now. */
export const isPanelOpen = (info) => Date.now() - (info?.panel?.watch ?? 0) < 60_000;
/** The app is open and shows this chat. */
export const isOpen = (pc, chat) => pc?.open === chat && Date.now() - (pc.phoneAt ?? 0) < 60_000;
export function pollEvery(pc) {
  // The last one failed. Waiting for the next ordinary one could take a minute.
  if (pc?.failed) return Math.min(500 * 2 ** pc.failed, 10_000);
  // The keeper hears at once when there is something new. This is only in case it missed one.
  if (Date.now() - (pc?.bell ?? 0) < 150_000) return Date.now() - (pc.phoneAt ?? 0) < 60_000 ? 10_000 : 60_000;
  if (Date.now() - (pc?.phoneAt ?? 0) < 60_000) return 2000; // The app is open.
  const quiet = Date.now() - (pc?.active ?? 0);
  if (quiet < 10 * 60_000 || pc?.chats?.some((c) => isWatched(c) || isPanelOpen(c))) return 3000;
  return quiet < 60 * 60_000 ? 10_000 : 15_000;
}

function liveStates() {
  const states = {};
  const info = {};
  for (const name of readdirSync(STATE)) {
    const chat = name.match(/^(.+)\.live\.json$/)?.[1];
    if (!chat) continue;
    const live = readState(chat, 'live');
    if (!isLive(live)) continue;
    states[chat] = isBusy(chat) ? 'busy' : 'idle';
    info[chat] = live;
  }
  const awake = keeper();
  if (isLive(awake) && wakeAllowed()) for (const [chat, state] of Object.entries(awake.ready ?? {})) states[chat] ??= state;
  return { states, info };
}

/** Open permission prompts by chat. Whoever waits for one renews its file, so one that was killed drops out. */
function openAsks() {
  const asks = {};
  for (const name of readdirSync(STATE)) {
    const [, chat, kind] = name.match(/^(.+)\.(ask-[\w-]+)\.json$/) ?? [];
    if (!chat) continue;
    const entry = readState(chat, kind);
    if (isFresh(entry, 20_000)) (asks[chat] ??= []).push(entry.ask);
    else if (entry) dropState(chat, kind);
  }
  for (const list of Object.values(asks)) list.sort((a, b) => a.at - b.at).splice(20);
  return asks;
}

// Chats opened from the phone. They look like the desktop app's own entries, so everything else treats them alike.
const OWN = join(dirname(CONFIG), 'chats');
const ownFile = (chat) => join(OWN, `${chat}.json`);
const isOwn = (chat) => /^pocket_[\w-]{36}$/.test(chat ?? '');
export const ownChat = (chat) => (isOwn(chat) ? readJson(ownFile(chat)) : null);
export function saveOwnChat(s) {
  mkdirSync(OWN, { recursive: true });
  writeJson(ownFile(s.sessionId), s);
}
/** Without archived ones, unless asked for `all`. */
export const ownChats = (all) => (existsSync(OWN) ? readdirSync(OWN) : []).map((f) => ownChat(basename(f, '.json'))).filter((s) => s && (all || !s.isArchived));

/**
 * Settings the user changed on the phone. The desktop app keeps its own copy, which stays as it is, so each one is only
 * valid until the user changes the same thing on the PC.
 */
const SETTINGS = ['model', 'effort', 'permissionMode', 'title'];
function withSettings(s) {
  const set = readState(s.sessionId, 'set');
  if (!set) return s;
  const mine = SETTINGS.filter((k) => set[k] && set[k].was === (s[k] ?? null)).map((k) => [k, set[k].now]);
  return { ...s, ...Object.fromEntries(mine), shownTitle: s.title }; // `shownTitle`: the one at the PC.
}
export function setChat(chat, changes) {
  const own = ownChat(chat);
  const twin = own && twinOf(own, storedChats());
  if (own && !twin) return saveOwnChat({ ...own, ...changes });
  const stored = twin ?? storedChats().find((s) => s.sessionId === chat);
  if (!stored) return;
  const set = { ...readState(chat, 'set') };
  for (const [k, now] of Object.entries(changes)) set[k] = { was: stored[k] ?? null, now };
  writeState(chat, 'set', set);
}

const twinOf = (own, stored) => stored.find((s) => s.sessionId === own.twin) ?? stored.find((s) => s.cliSessionId === own.cliSessionId);
/** Notes which entries of the desktop app belong to chats from the phone. What the phone set up counts on until the user changes it at the PC. */
export function pairTwins() {
  const stored = storedChats();
  for (const own of ownChats()) {
    const twin = twinOf(own, stored);
    if (!twin || own.twin === twin.sessionId) continue;
    setTwin(twin.sessionId, own.sessionId);
    const set = { ...readState(own.sessionId, 'set') };
    for (const k of SETTINGS) if (own[k] && own[k] !== twin[k] && !(k === 'title' && own.unnamed)) set[k] = { was: twin[k] ?? null, now: own[k] };
    writeState(own.sessionId, 'set', set);
    saveOwnChat({ ...own, twin: twin.sessionId });
  }
}
/** Has to be known before the desktop app opens the chat, because its process already reports under that name. */
export function setTwin(twin, chat) {
  if (readJson(TWINS)?.[twin] !== chat) writeJson(TWINS, { ...readJson(TWINS), [twin]: chat });
}

/** All chats of the desktop app and the phone, without archived ones. A chat that both have is one. `twin` is its name in the desktop app. */
export function desktopChats() {
  const stored = storedChats();
  const paired = new Set();
  const mine = ownChats(true).flatMap((own) => {
    const there = twinOf(own, stored);
    if (there) paired.add(there.sessionId);
    if (own.isArchived || (!there && listed.archived.has(own.twin))) return [];
    if (!there) return [own];
    const at = Math.max(own.lastActivityAt ?? 0, there.lastActivityAt ?? 0);
    return [{ ...there, sessionId: own.sessionId, twin: there.sessionId, lastActivityAt: at }];
  });
  return [...stored.filter((s) => !paired.has(s.sessionId)), ...mine].map(withSettings);
}
/** Whether the desktop app has an entry under this name. */
export function hasStored(id) {
  try {
    return readdirSync(DESKTOP, { recursive: true }).some((f) => basename(f) === `${id}.json`);
  } catch {
    return false;
  }
}
export const chatWith = (chat) => desktopChats().find((s) => s.sessionId === chat);

// The desktop app's files hold about 1 MB per chat, of which a few fields matter here. Reading them all takes half a second, so each is only
// read again when it has changed. The notes are shared, because every new session starts a process that needs them.
const NOTES = join(STATE, 'desktop-2.json');
const KEEP = [
  'sessionId', 'cliSessionId', 'cwd', 'originCwd', 'title', 'createdAt', 'lastActivityAt', 'lastFocusedAt', 'isStarred', 'isArchived', 'model', 'effort', 'permissionMode',
];
let notes = null; // By file: when it changed, its size and the fields.
let listed = { at: 0, files: [], chats: [], archived: new Set() };

/** What the desktop app stores about its chats. */
function storedChats() {
  notes ??= readJson(NOTES) ?? {};
  // The keeper is told when something has changed there.
  if (untouched && notes) return listed.chats;
  untouched = Boolean(watching);
  if (watching || Date.now() - listed.at > 5000) {
    listed = { at: Date.now(), files: [], chats: [], archived: new Set() };
    try {
      listed.files = readdirSync(DESKTOP, { recursive: true }).filter((f) => /^local_[\w-]+\.json$/.test(basename(f)));
    } catch {}
  }
  const now = {};
  let fresh = 0;
  for (const file of listed.files) {
    const stat = statSync(join(DESKTOP, file), { throwIfNoEntry: false });
    if (!stat) continue;
    const old = notes[file];
    if (old?.at === stat.mtimeMs && old.size === stat.size) {
      now[file] = old;
      continue;
    }
    fresh++;
    let s = null;
    try {
      s = JSON.parse(readFileSync(join(DESKTOP, file), 'utf8'));
    } catch {}
    // Being written right now: the old one is good enough until the next look.
    if (s) now[file] = { at: stat.mtimeMs, size: stat.size, s: Object.fromEntries(KEEP.filter((k) => s[k] !== undefined).map((k) => [k, s[k]])) };
    else if (old) now[file] = old;
  }
  notes = now;
  if (fresh > 5) writeJson(NOTES, notes);
  const all = Object.values(notes).map((n) => n.s).filter((s) => validId(s.sessionId));
  listed.archived = new Set(all.filter((s) => s.isArchived).map((s) => s.sessionId));
  return (listed.chats = all.filter((s) => !s.isArchived));
}

let watching = null;
let untouched = false; // Nothing has changed since the last look.
/** Calls `changed` when the desktop app has written something, but not more often than every few seconds: while Claude works it writes a lot. */
export function watchDesktop(changed) {
  let later = null;
  try {
    watching = watchFiles(DESKTOP, { recursive: true, persistent: false }, () => {
      later ??= setTimeout(() => {
        later = null;
        untouched = false;
        changed();
      }, 4000).unref();
    });
    watching.on('error', () => ((watching = null), (untouched = false)));
  } catch {} // No desktop app here.
}

/** Calls `changed(chat, kind)` for the local state of a chat, and `changed('', 'keeper')` when there is a new keeper. */
export function watchState(changed) {
  mkdirSync(STATE, { recursive: true });
  const watcher = watchFiles(STATE, { persistent: false }, (_, name) => {
    if (!name) return changed('', 'all');
    if (name === 'keeper.json') return changed('', 'keeper');
    const [, chat, kind] = name.match(/^([\w-]+)\.([\w-]+)\.json$/) ?? [];
    if (chat) changed(chat, kind);
  });
  watcher.on('error', () => {});
}

/** The desktop app's open chats, newest first, plus terminal sessions that are listening. */
function collectChats(live) {
  const found = new Map();
  for (const s of desktopChats()) {
    found.set(s.sessionId, {
      id: s.sessionId,
      title: s.title || 'Neuer Chat',
      project: basename((s.cwd ?? '').replaceAll('\\', '/')),
      // Rounded, so ordinary work does not count as a change every minute.
      at: Math.floor((s.lastActivityAt ?? 0) / 600_000) * 600_000,
      starred: Boolean(s.isStarred),
    });
  }
  for (const [id, entry] of Object.entries(live)) {
    if (found.has(id)) continue;
    const at = Math.floor(Date.now() / 600_000) * 600_000;
    found.set(id, { id, title: entry.title || entry.project || 'Terminal', project: entry.project ?? '', at, starred: false });
  }
  const sorted = [...found.values()].sort((a, b) => b.at - a.at);
  const keep = new Set([...sorted.slice(0, 30).map((c) => c.id), ...Object.keys(live)]);
  return sorted.filter((c) => keep.has(c.id));
}

function takeLock() {
  mkdirSync(STATE, { recursive: true });
  try {
    closeSync(openSync(LOCK, 'wx'));
    return true;
  } catch {
    try {
      // Left behind by a process that was killed.
      if (Date.now() - statSync(LOCK).mtimeMs > 40_000) rmSync(LOCK, { force: true });
    } catch {}
    return false;
  }
}

/**
 * Reports what the chats on this PC do and stores the server's answer for all of them. `bell`: whether the keeper hears of news by itself.
 * `echo`: the server should call out to this PC, see bell.mjs. The result says whether it did.
 */
export async function refresh({ force = false, include, list = false, bell, echo = false } = {}) {
  if (!force && keeperFollows()) return;
  let locked = takeLock();
  for (let i = 0; force && !locked && i < 100; i++) {
    await sleep(100);
    locked = takeLock();
  }
  if (!locked) return;
  const before = shared() ?? {};
  const next = { ...before, at: Date.now(), failed: (before.failed ?? 0) + 1, ...(bell !== undefined && { bell: bell ? Date.now() : 0 }) };
  try {
    const { states, info } = liveStates();
    if (include && !info[include]) info[include] = { project: basename(process.cwd().replaceAll('\\', '/')) };
    for (const chat of Object.keys(before.states ?? {})) states[chat] ??= 'away';

    const body = {};
    const changed = JSON.stringify(states) !== JSON.stringify(before.states ?? {});
    // Less than the pause between two looks, so that every one of them counts. Without a report for 150 s the phone shows the PC as gone.
    if (changed || !isFresh({ at: before.reportedAt }, 45_000)) Object.assign(body, { states, still: !changed });
    const asks = openAsks();
    // A prompt in a brand-new chat must not wait until the chat list is due.
    const unknown = Object.keys(asks).some((chat) => !before.chats?.some((c) => c.id === chat));
    const checkChats = include || list || unknown || !isFresh({ at: before.checkedAt }, 60_000);
    let hash = before.hash;
    if (checkChats) {
      const chats = collectChats(info);
      hash = createHash('sha256').update(JSON.stringify(chats)).digest('hex');
      if (hash !== before.hash) body.chats = chats;
    }

    const ids = Object.fromEntries(Object.entries(asks).map(([chat, list]) => [chat, list.map((a) => a.id)]));
    const loud = Object.values(asks).flat().filter((a) => a.notify).map((a) => a.id); // Some only later, when the user has left the PC.
    for (const chat of new Set([...Object.keys(ids), ...Object.keys(before.asks ?? {})])) {
      if (JSON.stringify(ids[chat]) !== JSON.stringify(before.asks?.[chat]) || ids[chat]?.some((a) => loud.includes(a) && !before.loud?.includes(a))) (body.asks ??= []).push({ chat, asks: asks[chat] ?? [] });
    }

    // Settings and context, as the keeper sees them. Only what changed.
    const about = readJson(INFO) ?? {};
    const told = { ...before.told };
    for (const c of before.chats ?? []) {
      const json = JSON.stringify(about[c.id]);
      if (json && json !== told[c.id]) ((body.info ??= {})[c.id] = about[c.id]), (told[c.id] = json);
    }

    // Live views: at most about 1 MB per call, the rest goes with the next one. The keeper reads those of closed chats.
    let room = 1_000_000;
    for (const chat of new Set([...Object.keys(info), ...(before.chats ?? []).filter(isWatched).map((c) => c.id)])) {
      const events = [];
      for (const event of (readState(chat, 'mirror')?.out ?? []).slice(0, 100)) {
        room -= JSON.stringify(event).length * 1.1;
        if (room < 0) break;
        events.push(event);
      }
      if (events.length) (body.live ??= []).push({ chat, events });
    }
    if (body.live) body.now = Date.now();

    if (echo) body.echo = true;

    const { chats, todo = [], phoneAt = 0, open = '', echo: called } = await api('POST', 'pc', body, body.live ? 1 : 2);
    if (before.failed > 1) note(`Server wieder da nach ${before.failed} Versuchen`);
    Object.assign(next, { failed: 0, chats, todo, phoneAt, open, told: Object.fromEntries(chats.filter((c) => c.info && told[c.id]).map((c) => [c.id, told[c.id]])) });
    next.loud = loud;
    next.asks = Object.fromEntries(Object.entries(ids).filter(([chat]) => chats.some((c) => c.id === chat)));
    if (body.asks) next.active = Date.now();
    if (body.states) {
      next.states = Object.fromEntries(Object.entries(states).filter(([, s]) => s !== 'away'));
      next.reportedAt = Date.now();
    }
    if (checkChats) Object.assign(next, { hash, checkedAt: Date.now() });
    const lasts = (list) => JSON.stringify(list?.map((c) => [c.id, c.last?.id]));
    if (lasts(chats) !== lasts(before.chats)) next.active = Date.now();
    return { echo: Boolean(called) };
  } catch (error) {
    if (next.failed === 2) note(`Server nicht erreichbar: ${error?.message ?? error}`);
    if (force) throw error;
    // Offline or a server hiccup. "failed" is stored below, so the next try comes soon.
  } finally {
    saveShared(next, bell !== undefined);
    rmSync(LOCK, { force: true });
  }
}

/** What the server knows about a chat right now. */
export async function chatInfo(chat) {
  await refresh({ force: true });
  return shared()?.chats?.find((c) => c.id === chat);
}
