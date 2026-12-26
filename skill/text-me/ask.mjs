// Permission prompts on the phone. Claude Code runs this while its own dialog is open on the PC. Whoever answers first decides.
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { isAway } from './away.mjs';
import { clean, clip, describe, readRows, toolName } from './live.mjs';
import { api, dropState, pollEvery, readState, refresh, sessionAlive, shared, sleep, wanted, writeState } from './lib.mjs';

// These dialogs want more than a yes or no. In chats the keeper opened it relays them itself.
const NOT_HERE = ['AskUserQuestion', 'ExitPlanMode'];
const LONGEST = 6000;

/** Characters that can make a command look different from what it is. */
const visible = (text) => text.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '\ufffd');

/** Tells whether the PC has answered: the tool call this is about then has a result. */
function watchTranscript(input) {
  const path = input.agent_id
    ? join(dirname(input.transcript_path), basename(input.transcript_path, '.jsonl'), 'subagents', `agent-${input.agent_id}.jsonl`)
    : input.transcript_path;
  const wanted = JSON.stringify(input.tool_input);
  const open = new Map(); // Calls without a result, by id. The value says whether the input is exactly ours.
  let next = null;
  let call = null;
  let looks = 0;
  return () => {
    let read;
    try {
      read = readRows(path, next, 1_000_000);
    } catch {
      return false;
    }
    next = read.next;
    let done = false;
    for (const row of read.rows) {
      if (!Array.isArray(row.message?.content)) continue;
      for (const b of row.message.content) {
        if (b.type === 'tool_use' && b.name === input.tool_name) open.set(b.id, JSON.stringify(b.input) === wanted);
        if (b.type === 'tool_result') {
          open.delete(b.tool_use_id);
          if (b.tool_use_id === call) done = true;
        }
      }
    }
    call ??= [...open].findLast(([, same]) => same)?.[0];
    // Claude Code may have tidied the input. Give the exact call some time to show up first.
    if (++looks > 5) call ??= [...open.keys()].at(-1);
    return done;
  };
}

/** Waits for a decision from the phone. Returns nothing when `over` says that it is not needed any more. */
export async function waitForAnswer(chat, ask, over) {
  const kind = `ask-${ask.id}`;
  let beatAt = 0;
  let loud = ask.notify;
  try {
    for (;; await sleep(300)) {
      if (over()) return;
      if (Date.now() - beatAt > 5000 || loud !== ask.notify) {
        beatAt = Date.now();
        loud = ask.notify;
        writeState(chat, kind, { at: beatAt, ask });
      }
      let pc = shared();
      const age = Date.now() - (pc?.at ?? 0);
      if (age > pollEvery(pc) || (age > 1500 && !pc?.asks?.[chat]?.includes(ask.id))) {
        await refresh();
        pc = shared();
      }
      const answerIn = (chats) => chats?.find((c) => c.id === chat)?.asks?.find((a) => a.id === ask.id)?.answer;
      if (!answerIn(pc?.chats)) continue;
      // The local copy is a plain file. A decision only counts straight from the server.
      const answer = answerIn((await api('POST', 'pc', {}).catch(() => null))?.chats);
      if (answer) return answer;
    }
  } finally {
    dropState(chat, kind);
    await refresh(); // Takes it off the phone.
  }
}

const WHERE = { session: 'in diesem Chat', localSettings: 'in diesem Projekt', projectSettings: 'in diesem Projekt', userSettings: 'in allen Projekten' };
/**
 * What Claude Code suggests to allow for good, and how the phone puts it. Only things that allow something small count, never a switch to
 * a mode without questions. `modes`: whether a hook or program like this one may change the mode at all.
 */
export function lasting(suggestions, modes) {
  const rules = (Array.isArray(suggestions) ? suggestions : []).filter((s) =>
    (s?.type === 'addRules' && s.behavior === 'allow' && s.rules?.length) || (s?.type === 'addDirectories' && s.directories?.length) || (modes && s?.type === 'setMode' && s.mode === 'acceptEdits'));
  const said = rules.map((s) => {
    const what = s.type === 'addRules' ? s.rules.map((r) => (r.ruleContent ? `${toolName(r.toolName)}: ${r.ruleContent}` : toolName(r.toolName))).join(', ')
      : s.type === 'setMode' ? 'Alle Änderungen an Dateien' : `Ordner ${s.directories.join(', ')}`;
    return `${what} (${WHERE[s.destination] ?? 'in diesem Chat'})`;
  });
  return { rules, label: visible(clip(clean(said.join('\n')), 280)) };
}

/** What the phone shows of a permission prompt. */
export function askFor(tool, input, cwd, notify, always = '') {
  const { title, body, lang } = describe(tool, input, cwd);
  const full = visible(clean(body));
  return {
    id: randomUUID(), at: Date.now(), tool: toolName(tool), title: clip(visible(clean(title)), 300).replaceAll('\n', ' '),
    body: clip(full, LONGEST), lang: lang || 'text', cut: full.length > LONGEST, notify, ...(always && { always }),
  };
}

export const DENIED = 'The user denied this on their phone. Do not try to get the same result another way. Say what you wanted to do and wait for them.';

/** Handles a PermissionRequest hook. Printing nothing leaves the decision to the dialog on the PC. */
export async function permission(chat, input) {
  if (input.permission_mode === 'dontAsk') return;
  const turn = readState(chat, 'turn');
  if (NOT_HERE.includes(input.tool_name)) {
    const { questions = [], plan } = input.tool_input ?? {};
    const about = plan ? 'Claude hat am PC einen Plan und wartet auf dein Okay.' : `Claude fragt am PC: ${questions.map((q) => q.question).join(' ')}`;
    // The keeper passes it on when nobody is there, see `finished` in keeper.mjs.
    return writeState(chat, 'done', { at: Date.now(), began: Date.now(), text: clip(clean(about), 1500), asks: true });
  }
  const always = lasting(input.permission_suggestions, false);
  // Someone who sits at the PC sees the dialog there. Someone who texted needs a notification.
  const ask = askFor(input.tool_name, input.tool_input ?? {}, input.cwd, Boolean(turn?.busy && turn.phone), always.label);
  const answeredHere = watchTranscript(input);
  let over = false;
  if (!ask.notify && wanted() !== 'never') (wanted() === 'always' ? Promise.resolve(true) : isAway(() => over)).then((away) => (ask.notify = away && !over));
  const answer = await waitForAnswer(chat, ask, () => answeredHere() || !sessionAlive());
  over = true;
  if (!answer) return;
  const decision = answer === 'deny'
    ? { behavior: 'deny', message: DENIED }
    : { behavior: 'allow', ...(answer === 'always' && { updatedPermissions: always.rules }) };
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }));
}
