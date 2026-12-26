// Runs from Claude Code hooks as `hook.mjs busy|idle|end|ask|typed`. Notes whether the session is working, then waits in the background for a
// text from the phone. Ending with exit code 2 hands the text to Claude and wakes an idle session.
// `typed` runs before a prompt from the PC. When Claude is at work on something from the phone in the same chat, the prompt goes to that Claude.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { permission } from './ask.mjs';
import { readable } from './files.mjs';
import { collect, spoken, watchStops } from './live.mjs';
import {
  api, chatOf, dropState, ensureKeeper, isAsking, isBehind, isBusy, isHosted, isLive, isOpen, isWatched, keeperFollows, keeperServes, LISTENER_VERSION, pollEvery, readState, refresh, sessionAlive, shared,
  sleep, wakeAllowed, writeState,
} from './lib.mjs';

// Interactive sessions only. Scripts that run Claude without a person are not chats.
const INTERACTIVE = ['claude-desktop', 'cli', 'claude-vscode'];

async function hook(state) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const chat = chatOf(input.session_id);
    if (!chat) return;
    // Opened by the keeper for the phone. It follows that chat itself, prompts and answers included.
    const pid = process.env.CLAUDE_PID;
    const woken = Boolean(pid) && readState(chat, 'host')?.pid === pid;
    if (!INTERACTIVE.includes(process.env.CLAUDE_CODE_ENTRYPOINT) && !woken && !process.env.CLAUDE_CONNECT_TEST) return;
    if (!woken && pid && !['end', 'typed'].includes(state) && readState(chat, 'proc')?.pid !== pid) writeState(chat, 'proc', { pid, at: Date.now() });
    if (woken) {
      if (state !== 'end') return;
      const last = readState(chat, 'turn');
      if (!last?.pid || last.pid === pid) dropState(chat, 'turn'); // Unless somebody goes on at the PC.
      return ensureKeeper();
    }
    const prompt = input.hook_event_name === 'UserPromptSubmit' && !input.agent_id;
    const over = prompt && isBehind(chat, pid) && passesOn() && typedIn(input.prompt);
    if (state === 'typed') return over ? passOn(chat, over) : undefined;
    if (over) return;
    if (state === 'ask') return await permission(chat, input);
    // A subagent working in the background does not make the session busy.
    if (input.agent_id) return;
    if (state === 'end') {
      // An old process that ends late must not sign off the one that took over.
      if (pid && (readState(chat, 'proc')?.pid ?? pid) !== pid) return;
      dropState(chat, 'proc');
      dropState(chat, 'live');
      if (!isHosted(chat, pid)) dropState(chat, 'turn');
      ensureKeeper(); // From here on it has to listen for this chat.
      return;
    }
    // A session often starts together with its first prompt, or restarts in the middle of a turn to compact.
    // Neither may turn "busy" into "idle".
    const starting = input.hook_event_name === 'SessionStart';
    const settled = input.source === 'compact' || Date.now() - (readState(chat, 'turn')?.at ?? 0) < 10_000;
    const turn = readState(chat, 'turn');
    // A text from the live view started or joined this turn, so the user waits for its answer there.
    const answers = state === 'busy' && Boolean(turn?.busy && turn.answers);
    // Someone who texted is not at the PC, so permission prompts in this turn come with a notification.
    const phone = state === 'busy' && Boolean(turn?.busy && turn.phone);
    // The desktop app starts a process as soon as somebody looks at the chat. That says nothing about the one that works for the phone.
    if (starting && isHosted(chat, pid)) return void (await watch(chat, input));
    if (!starting || !settled) writeState(chat, 'turn', { busy: state === 'busy', at: Date.now(), answers, phone, ...(pid && { pid }) });
    if (input.hook_event_name === 'Stop') {
      if (turn?.answers) await answer(chat, input.last_assistant_message);
      // The keeper tells the phone when nobody is at the PC.
      else if (turn?.busy && spoken(input.last_assistant_message)) writeState(chat, 'done', { at: Date.now(), began: turn.at, text: spoken(input.last_assistant_message) });
    }
    const got = await watch(chat, input);
    if (!got) return;
    const { texts, live } = got;
    console.error(
      `The user texted you from their phone, in this session's Claude Connect chat:\n\n${texts}\n\n` +
        (/^\/[\w:-]/m.test(texts)
          ? 'A text that starts with /name asks for the skill of that name: use the Skill tool for it. Commands of Claude Code ' +
            'itself, such as /compact, cannot be started from here while the chat is open on the PC. Say so if they ask for one.\n'
          : '') +
        (live
          ? 'Treat it as their next message. They have the live view open on their phone and see everything you write ' +
            'and do, so just answer here as usual. Do not repeat your answer with connect.mjs send. Use that only ' +
            'for pictures and files. They cannot answer dialogs such as AskUserQuestion there, so ask in plain text.'
          : 'Treat it as their next message. Answer in that chat with the text-me skill ' +
            '(connect.mjs send), because they are on their phone.'),
    );
    process.exitCode = 2;
  } catch {
    // A problem here must never disturb the session.
  }
}

/** Whether `typed` is set up on this PC. Without it, a prompt from the PC goes ahead in any case. */
function passesOn() {
  try {
    return /hook\.mjs\\?"? typed/.test(readFileSync(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'), 'utf8'));
  } catch {
    return false;
  }
}
/**
 * What a person has typed, or nothing. Notices that programs put in as a prompt start with a tag and must not pass for the user's words. The desktop app
 * puts a reminder of its own before the first prompt of a chat that comes from elsewhere. It is about that app and stays behind.
 */
function typedIn(prompt) {
  const text = typeof prompt === 'string' ? prompt.replace(/^(\s*<system-reminder>[\s\S]*?<\/system-reminder>)+/, '').trim() : '';
  return /^(<|\[SYSTEM NOTIFICATION)/.test(text) ? '' : text;
}

function passOn(chat, text) {
  writeState(chat, `typed-${randomUUID()}`, { text, at: Date.now() });
  ensureKeeper();
  console.log(JSON.stringify({ decision: 'block', reason: 'Eingereiht: Claude arbeitet in diesem Chat gerade an deiner Nachricht vom Handy und macht danach hiermit weiter. Beides erscheint hier, sobald es fertig ist.' }));
}

/** In the live view Claude just answers as usual. This turns the answer into a message with a notification. */
async function answer(chat, text) {
  const t = spoken(text);
  if (t) await api('POST', 'messages', { chat, text: t, cid: randomUUID() }, 8).catch(() => {});
}

/** Resolves with the texts to hand over, or nothing when another listener has this chat. */
async function watch(chat, input) {
  const other = readState(chat, 'live');
  // A restarted chat takes over from the listener of its old process, which may linger for a while.
  const pid = process.env.CLAUDE_PID;
  if (isLive(other) && other.v === LISTENER_VERSION && other.pid === pid && (!other.still || other.path === input.transcript_path)) return;
  const id = randomUUID();
  const project = basename((input.cwd ?? '').replaceAll('\\', '/'));
  const about = { id, v: LISTENER_VERSION, pid, title: input.session_title, project, path: input.transcript_path };
  const beat = () => writeState(chat, 'live', { ...about, at: Date.now() });
  // The keeper follows chats of the desktop app and hands over their texts. Nobody has to wait here for that.
  if (pid && wakeAllowed() && /^(local|pocket)_/.test(chat)) {
    writeState(chat, 'live', { ...about, at: Date.now(), still: true });
    return ensureKeeper();
  }
  beat();
  ensureKeeper();
  let beatAt = Date.now();
  let checked = 0;
  let waiting = [];
  const stoppedAt = watchStops(input.transcript_path);

  for (;; await sleep(isOpen(shared(), chat) ? 300 : 1000)) {
    if (readState(chat, 'live')?.id !== id) return;
    if (!sessionAlive()) {
      ensureKeeper();
      return dropState(chat, 'live');
    }
    if (Date.now() - beatAt > 15_000) {
      beat();
      ensureKeeper();
      beatAt = Date.now();
    }

    // Stopped on the PC: no Stop hook runs then, so this ends the turn.
    const follows = keeperFollows();
    const stop = follows ? 0 : stoppedAt();
    if (stop > (readState(chat, 'turn')?.at ?? 0)) writeState(chat, 'turn', { busy: false, at: stop });
    const busy = isBusy(chat);
    let pc = shared();
    const mine = pc?.chats?.find((c) => c.id === chat);
    const unsent = follows ? 0 : collect(chat, input.transcript_path, mine?.live);
    // Nobody looking: larger parcels less often.
    const every = unsent ? (isOpen(pc, chat) ? 400 : isWatched(mine) ? 2000 : 15_000) : pollEvery(pc);
    if (!follows && (!pc || Date.now() - pc.at > Math.min(every, pollEvery(pc)) || pc.states?.[chat] !== (busy ? 'busy' : 'idle'))) {
      await refresh();
      pc = shared();
    }
    const info = pc?.chats?.find((c) => c.id === chat);
    // The keeper hands over the texts as real input. Terminals have no other way than this one.
    if (keeperServes(chat) || !info?.last || isAsking(chat)) continue;

    const seen = Math.max(info.readClaude, readState(chat, 'seen')?.id ?? 0);
    waiting = waiting.filter((m) => m.id > seen);
    const from = Math.max(seen, checked);
    if (info.last.id > from) {
      try {
        const { messages } = await api('GET', `messages?chat=${chat}&after=${from}`, undefined, 1);
        waiting.push(...messages.filter((m) => m.from === 'phone'));
        checked = messages.at(-1)?.id ?? from;
      } catch {
        continue;
      }
    }
    // While Claude works, texts wait until it is done, unless the user pressed "Send now".
    if (!waiting.length || (isBusy(chat) && info.urgent < waiting[0].id)) continue;

    const last = waiting.at(-1).id;
    writeState(chat, 'seen', { id: last });
    const live = Boolean(info.live?.on);
    writeState(chat, 'turn', { busy: true, at: Date.now(), answers: live, phone: true });
    dropState(chat, 'live');
    await api('POST', 'chat', { chat, read: last }).catch(() => {});
    return { texts: (await Promise.all(waiting.map(readable))).join('\n\n'), live };
  }
}

await hook(process.argv[2]);
