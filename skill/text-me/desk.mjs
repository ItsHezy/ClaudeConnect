// Lets the desktop app at this PC catch up with what has happened from the phone, so both show the same chat.
// - A chat that began on the phone gets its entry in the app's list. For that it is opened once with the app's own link for chats from elsewhere, while nobody
//   is at the PC.
// - The app reads a chat only when it opens it. When the user looks at one there that has gone on from the phone, its window loads again.
// desk.cs watches the window for that, and only runs while there is something to catch up with.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG, dropState, hasStored, note, readState, saveOwnChat, ownChat, setTwin, sleep } from './lib.mjs';

const SOURCE = fileURLToPath(new URL('desk.cs', import.meta.url));
const HELPER = join(dirname(CONFIG), 'state', 'desk-1.dll'); // Built once. Another number whenever desk.cs changes.
const AWAY = Number(process.env.CLAUDE_CONNECT_AWAY ?? 60); // Seconds without mouse and keyboard.
const REST = 60_000; // Then the program is closed again.
const GAP = 8000; // At least between two reloads.
const AGAIN = 30_000; // How often the window follows something long, as long as nobody touches the PC.
const ABSENT = 60_000; // How long to leave it when the app does not run.

let eyes = null;
let now = null; // What desk.cs saw last.
let frontAt = 0;
let neededAt = 0;
let absentUntil = 0;
let wake = () => {};

function open() {
  const build = existsSync(HELPER) ? '' : `Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:CONNECT_SOURCE)) -OutputAssembly $env:CONNECT_DESK; `;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `$ErrorActionPreference='Stop'; ${build}Add-Type -Path $env:CONNECT_DESK; [Desk]::Run(${AWAY})`], {
    windowsHide: true, env: { ...process.env, CONNECT_SOURCE: SOURCE, CONNECT_DESK: HELPER }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const mine = (eyes = { child });
  let rest = '';
  let errors = '';
  child.stdin.on('error', () => {});
  child.stderr.on('data', (d) => (errors = (errors + d).slice(-400)));
  child.stdout.setEncoding('utf8').on('data', (text) => {
    const lines = (rest + text).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      try {
        const next = JSON.parse(line);
        if (next.stuck) {
          note('Fenster: ließ sich nicht nach vorn holen');
          continue;
        }
        if (next.front && !now?.front) frontAt = Date.now();
        now = next;
      } catch {}
    }
    wake();
  });
  const over = (why) => {
    if (eyes !== mine) return;
    eyes = now = null;
    absentUntil = Date.now() + ABSENT;
    note(`Fenster: Helfer aus (${String(why).replace(/\s+/g, ' ')} ${errors.replace(/\s+/g, ' ')})`);
  };
  child.on('error', (error) => over(error.message));
  child.on('close', over);
}
const say = (text) => eyes?.child.stdin.write(`${text}\n`);

/** Ends desk.cs. */
export function rest() {
  const old = eyes;
  eyes = now = null;
  old?.child.stdin.end();
}

/** The chat that the app's window shows. Its title is that of the window. Of several with the same title, it is the one that was opened last. */
export function pageOf(chats, title) {
  const same = chats.filter((s) => {
    const own = s.shownTitle ?? s.title;
    return own && title.startsWith(own) && /^( [-–—] |$)/.test(title.slice(own.length)); // "Title — Claude"
  });
  return same.reduce((a, s) => ((s.lastFocusedAt ?? 0) >= (a?.lastFocusedAt ?? 0) ? s : a), null);
}

let page = '';
let pageAt = 0; // Since when the window shows that chat.
let loading = null; // The last reload, until the app has shown the chat again.
let loadedAt = 0;
let bringing = false;

/**
 * Looks what there is to do. `chats`: all chats as the PC knows them. `hands`: isBusy(chat), works(chat) (busy with something from the phone), grew(chat, at) (whether the transcript has something newer),
 * end(chat) (ends the process the app keeps for a chat when it does not know all of it), leave(chat) (ends one that nobody needs), fresh() (chats that
 * could get an entry in the app), onPhone() (whether the user has the phone in their hands).
 */
export async function look(chats, hands, onNews) {
  if (process.platform !== 'win32' || process.env.CLAUDE_CONNECT_DESK === 'off' || Date.now() < absentUntil) return;
  wake = onNews;
  const behind = chats.filter((s) => (s.twin || s.sessionId.startsWith('local_')) && readState(s.sessionId, 'behind'));
  const fresh = bringing ? [] : hands.fresh();
  if (behind.length || fresh.length || bringing || chats.some((s) => hands.works(s.sessionId))) neededAt = Date.now();
  if (Date.now() - neededAt > REST) return void (eyes && rest());
  if (!eyes) return open();
  if (!now) return;
  if (!now.app) {
    // It reads everything again when it starts.
    for (const s of behind) dropState(s.sessionId, 'behind');
    absentUntil = Date.now() + ABSENT;
    return rest();
  }
  if (bringing) return;
  const here = pageOf(chats, now.title);
  if ((here?.sessionId ?? '') !== page) [page, pageAt] = [here?.sessionId ?? '', Date.now()];
  if (loading && !loading.failed) {
    if ((chats.find((s) => s.sessionId === loading.chat)?.lastFocusedAt ?? 0) >= loading.at) {
      // Every chat it shows from now on is read again, not only this one.
      for (const s of behind) if (readState(s.sessionId, 'behind').at <= loading.at) dropState(s.sessionId, 'behind');
      loading = null;
    } else if (Date.now() - loading.at < 15_000) return;
    else {
      if (loading.tries > 1) dropState(loading.chat, 'behind'); // It does not want to. The next thing from the phone is another try.
      loading.failed = true;
    }
  }
  // Someone who looks at their phone does not mind the window at the PC changing for a moment.
  if (fresh.length && (now.away || (now.calm && hands.onPhone())) && !now.full) {
    bringing = true;
    return void bring(fresh, here, hands).catch(() => {}).finally(() => ((bringing = false), wake()));
  }
  // It loads again when somebody looks at it there. That can also be while another window has the keyboard, but then nobody may be typing.
  const quiet = now.calm || (now.still && hands.onPhone());
  if (!here || !(now.front || (now.seen && !now.full && quiet))) return;
  const at = readState(page, 'behind')?.at ?? (quiet && loadedAt && Date.now() - loadedAt > AGAIN && hands.works(page) ? loadedAt : 0);
  if (!at || Date.now() - loadedAt < GAP) return;
  // Not into someone's typing, unless they have only just come here.
  if (now.front && !now.still && Date.now() - Math.max(frontAt, pageAt) > 2500) return;
  const busy = hands.isBusy(page);
  if (busy ? !hands.grew(page, at + 300) : Date.now() - at < 500) return void (at !== loadedAt && setTimeout(wake, 500));
  const mine = (loading = { chat: page, at: Date.now(), tries: loading?.chat === page ? loading.tries + 1 : 1 });
  if (!busy) await hands.end(page);
  mine.at = loadedAt = Date.now();
  say('reload');
}

/** Gives chats from the phone their entry in the app, and then puts the window back to where it was. */
async function bring(fresh, here, hands) {
  say('mark');
  const done = [];
  for (const own of fresh.slice(0, 10)) {
    if (done.length && !now?.calm) break; // Somebody is back.
    const twin = `local_${own.cliSessionId}`;
    // Known before the app opens it, because its process already reports under that name.
    setTwin(twin, own.sessionId);
    const tried = { n: (own.tried?.n ?? 0) + 1, at: Date.now() };
    saveOwnChat({ ...ownChat(own.sessionId), tried });
    say(`open claude://resume?session=${own.cliSessionId}`);
    let there = false;
    for (let i = 0; i < 40 && !there; i++) {
      await sleep(300);
      there = hasStored(twin);
    }
    note(`Fenster: Chat vom Handy ${there ? 'ist in der App' : 'kam nicht in der App an'}`);
    if (!there) break;
    dropState(own.sessionId, 'behind');
    await sleep(1500);
    // The app starts Claude for every chat it shows. Nobody needs that for the one before any more.
    if (done.length) await hands.leave(done.at(-1));
    done.push(own.sessionId);
  }
  if (here) say(`open claude://claude.ai/epitaxy/${here.twin ?? here.sessionId}`);
  await sleep(here ? 1200 : 0);
  say('restore');
  if (here && done.length) await hands.leave(done.at(-1)); // Otherwise that one stays on the screen.
}
