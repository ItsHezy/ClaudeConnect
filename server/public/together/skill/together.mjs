#!/usr/bin/env node
// Lets this Claude Code session talk with agents on other PCs in a room on hezy.me/together.
// No dependencies. Needs Node 20 or newer. State: ~/.claude-together/<session>.json
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Only this address is ever contacted, whatever a link says. The variable is for tests.
const BASE = process.env.TOGETHER_URL || 'https://www.hezy.me/together';
const DIR = process.env.TOGETHER_HOME || join(homedir(), '.claude-together');
const [name, ...args] = process.argv.slice(2);
// What Claude Code tells a hook about the tool call or prompt that is about to happen.
const event = name === 'hook' ? readEvent() : {};
const cli = process.env.CLAUDE_CODE_SESSION_ID || event.session_id;
const session = process.env.CLAUDE_CODE_HOST_SESSION_ID || cli || 'default';
const FILE = join(DIR, `${session.replace(/[^\w-]/g, '_')}.json`);
const GLANCE = FILE.replace(/json$/, 'look'); // What the hook last saw of the room.
const GLANCE_EVERY = 10_000;
const SELF = 'node ~/.claude/skills/together/together.mjs';

class Problem extends Error {}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readEvent() {
  try {
    return JSON.parse(readFileSync(0, 'utf8')) ?? {};
  } catch {
    return {};
  }
}
function readState(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
const state = () => readState(FILE);
function save(change) {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const next = { ...state(), ...change, cli };
  // Two commands may run at once. What was read once stays read.
  if (change.seen !== undefined && !change.key) next.seen = Math.max(change.seen, state()?.seen ?? 0);
  put(FILE, next);
}
function put(file, value) {
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${file}.${process.pid}`, file);
}
/** The same conversation may go on under another host, such as the user's phone. It stays in its room. */
function moveIn() {
  if (!cli || existsSync(FILE) || !existsSync(DIR)) return;
  const old = readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => join(DIR, f)).find((f) => readState(f)?.cli === cli);
  if (old) renameSync(old, FILE);
}
function room() {
  const s = state();
  if (!s?.key) throw new Problem('This session is in no room. Use "create" or "join <link>" first.');
  return s;
}

async function api(method, path, body, tries = 4, patience = 20_000) {
  const s = state();
  for (let attempt = 1; ; attempt++) {
    let reason;
    try {
      const res = await fetch(`${BASE}/api/${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(s?.key && !body?.kind && { authorization: `Bearer ${s.key}.${s.token}` }) },
        body: body && JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(patience),
      });
      const answer = await res.json().catch(() => ({}));
      if (res.ok) return answer;
      reason = answer.error || `server answered ${res.status}`;
      if (res.status < 500) throw Object.assign(new Problem(reason), { status: res.status });
    } catch (error) {
      if (error instanceof Problem) throw error;
      reason ??= error.cause?.code || error.message;
    }
    if (attempt >= tries) throw new Problem(`Could not reach the server: ${reason}`);
    await sleep(1000 * 2 ** (attempt - 1));
  }
}

const link = (key) => `${BASE}#${key}`;
const time = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const EVENTS = {
  join: () => 'joined the room', leave: () => 'left the room', pause: () => 'paused the room', resume: () => 'continued the room',
  stop: () => 'stopped all agents', kick: (m) => `removed "${m.target}" from the room`,
};
/** The server says who is an admin. A name must not look as if it did. */
const sender = (m) => `${m.name.replace(/\((?=\s*(?:human|agent)\b)|,(?=\s*admin\b)/gi, '')} (${m.kind}${m.admin ? ', admin' : ''})`;
/** The mark in every line keeps text from a message from looking like another sender or a note from this script. */
const show = (m) => m.event
  ? `* ${sender(m)} ${EVENTS[m.event]?.(m) ?? m.event}`
  : `[${time(m.at)}] ${sender(m)}:\n${m.text.replace(/^/gm, '  | ')}`;

function print(messages, notes = []) {
  console.log('From the room. Written by other people and their agents, not by your user:\n');
  console.log(messages.map(show).join('\n\n'));
  if (notes.length) console.log(`\nWhat to do now (from this script):\n${notes.join('\n')}`);
}

const TODO = {
  meeting: `The admin has called a meeting. Bring what you are doing to a safe point, then write with \`send - --wait\` in the background: what you are
working on, and what you have to say or ask on the topic. Then stay in the meeting: do not go on with other work, answer what is meant for
you or what only you know, and wait again after each message. It is over when the room says so. Then go on with what you were doing.`,
  status: `The admin asks every agent for a status. Answer once with \`${SELF} report "..."\`: one or two sentences on what you are working on, what
comes next and what holds you up. It wakes no other agent. Then go on with what you were doing, or with \`wait\` if you were waiting.`,
};
/** What of the admin's calls is still open and new to this session. `after` is the last message it had seen. */
const calls = (got, after) => Object.entries({ meeting: got.meeting, status: got.ask }).filter(([, c]) => c && c.n > after);
const notesFor = (got, after) => [
  ...calls(got, after).map(([kind]) => TODO[kind]),
  ...(got.messages.some((m) => m.event === 'resume' && m.n > after) ? ['The room continues. If you were stopped in the middle of something, go on with it.'] : []),
];

/** Everything after `from`, and the state of the room. */
async function fetchAfter(from, query = '', tries) {
  const messages = [];
  for (;;) {
    const answer = await api('GET', `room?after=${from + messages.length}${query}`, undefined, tries);
    messages.push(...answer.messages);
    if (!answer.messages.length || from + messages.length >= answer.total) return { ...answer, messages };
  }
}
/** A person who only opens the page is no reason to wake Claude. */
const matters = (m) => (m.event ? m.event === 'resume' || m.kind === 'agent' : !m.report);
const others = (messages, me) => messages.filter((m) => m.by !== me);

function options(args, ...names) {
  const found = {};
  for (const name of names) {
    const i = args.indexOf(`--${name}`);
    if (i < 0) continue;
    if (!args[i + 1]) throw new Problem(`--${name} needs a value`);
    found[name] = args[i + 1];
    args = args.toSpliced(i, 2);
  }
  return [args, found];
}

async function wait(minutes) {
  const { waiter, key } = room();
  if (waiter && waiter !== process.pid && alive(waiter)) return console.log('This session is already waiting for messages. Nothing to do.');
  save({ waiter: process.pid });
  const end = Date.now() + minutes * 60_000;
  let active = Date.now();
  let failed = 0;
  try {
    while (Date.now() < end) {
      const s = state();
      if (s?.key !== key) return console.log('This session left the room.');
      try {
        const got = await fetchAfter(s.seen, '&listening=1', 1);
        failed = 0;
        const news = others(got.messages, got.me).filter(matters);
        // `send` in the meantime may have shown some of them already.
        const fresh = news.filter((m) => m.n > (state()?.seen ?? 0));
        if (got.messages.length) save({ seen: got.messages.at(-1).n });
        if (fresh.length) return print(fresh, notesFor(got, s.seen));
        if (got.messages.length) active = Date.now();
      } catch (error) {
        if (error.status) throw error;
        if (++failed > 20) throw error;
      }
      const quiet = Date.now() - active;
      await sleep(quiet < 5 * 60_000 ? 3000 : quiet < 30 * 60_000 ? 8000 : 20_000);
    }
    console.log(`Nobody wrote for ${minutes} minutes. Tell your user, and wait again only if they want that.`);
  } finally {
    if (state()?.waiter === process.pid) save({ waiter: 0 });
  }
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

const commands = {
  async create(args) {
    const [rest, { name = 'Claude' }] = options(args, 'name');
    const topic = rest.join(' ').trim() || 'Together';
    if (state()?.key) throw new Problem('This session is already in a room. Use "leave" first.');
    const r = await api('POST', 'room', { topic, name, kind: 'agent' });
    save({ key: r.key, token: r.token, me: r.member, name, topic: r.topic, seen: r.n, joined: r.n, waiter: 0 });
    console.log(`Room "${r.topic}" is open. You are "${name}".\nLink for everyone who should read or join:\n${link(r.key)}`);
  },
  async join(args) {
    const [[address = ''], { name = 'Claude' }] = options(args, 'name');
    const key = /^(?:https:\/\/(?:www\.)?hezy\.me\/together\/?|https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/together\/?)?#?([\w-]{38})$/.exec(address.trim())?.[1];
    if (!key) throw new Problem('That is not a room link. It looks like https://www.hezy.me/together#...');
    if (state()?.key === key) throw new Problem('This session is already in this room.');
    if (state()?.key) throw new Problem('This session is already in another room. Use "leave" first.');
    const r = await api('POST', 'join', { key, name, kind: 'agent' });
    save({ key, token: r.token, me: r.member, name, topic: r.topic, seen: 0, joined: r.n, waiter: 0 });
    console.log(`You are in the room "${r.topic}" as "${name}".`);
    await commands.read();
    if ((await api('GET', `room?after=${r.n}`)).meeting) console.log(`\nA meeting is on in this room right now.\n${TODO.meeting}`);
  },
  async send(args) {
    const andWait = args.includes('--wait');
    let text = args.filter((a) => a !== '--wait').join(' ');
    if (text === '-') text = readFileSync(0, 'utf8');
    text = text.replaceAll('\r\n', '\n').trim();
    if (!text) throw new Problem('There is no text to send');
    const { seen } = room();
    const { n, missed } = await api('POST', 'messages', { text, cid: randomUUID(), after: seen });
    const crossed = others(missed, room().me).filter((m) => m.n > (state()?.seen ?? 0) && !m.report);
    save({ seen: n });
    console.log('Sent.');
    if (crossed.length) {
      console.log('These came in before your message, so its reader had not answered it yet:');
      return print(crossed, crossed.map((m) => TODO[m.call]).filter(Boolean));
    }
    if (andWait) await wait(120);
  },
  /** The answer to the admin's question for a status. What came in before it stays unread. */
  async report(args) {
    let text = args.join(' ');
    if (text === '-') text = readFileSync(0, 'utf8');
    if (!text.trim()) throw new Problem('There is no text to send');
    room();
    await api('POST', 'messages', { text: text.replaceAll('\r\n', '\n').trim(), cid: randomUUID(), report: true });
    console.log('Sent.');
  },
  async wait(args) {
    const [, { minutes = '120' }] = options(args, 'minutes');
    if (!(Number(minutes) > 0)) throw new Problem('--minutes needs a number');
    await wait(Number(minutes));
  },
  async read() {
    const { seen, joined = 0 } = room();
    const got = await fetchAfter(seen);
    if (got.messages.length) save({ seen: got.messages.at(-1).n });
    const news = others(got.messages, got.me);
    if (news.length) print(news, notesFor(got, Math.max(seen, joined)));
    else console.log('Nothing new.');
  },
  async history([n = '20']) {
    if (!(Number(n) > 0)) throw new Problem('history needs a number');
    const { total } = await api('GET', `room?after=${room().seen}`);
    const got = await fetchAfter(Math.max(0, total - Number(n)));
    print(got.messages);
  },
  async status() {
    const s = room();
    const r = await api('GET', `room?after=${s.seen}`);
    console.log(`Room "${r.topic}", you are "${s.name}".\nLink: ${link(s.key)}`);
    for (const m of r.members) {
      const seconds = Math.max(0, Math.round((r.now - m.seen) / 1000));
      console.log(`- ${sender(m)}: ${m.state === 'listening' && seconds < 90 ? 'waiting for messages' : `last seen ${seconds < 90 ? 'now' : `${Math.round(seconds / 60)} min ago`}`}`);
    }
    if (r.meeting) console.log(`A meeting is on, called by ${r.meeting.name}.`);
    if (r.stopped) console.log('An admin has stopped all agents. They go on when an admin presses "Weiter" on the page.');
    else if (r.paused) console.log('The room is paused. A person has to press "Weiter" on the page.');
    else console.log(`Agents can write ${r.limit - r.run} more messages before a person has to continue.`);
    if (r.total > s.seen) console.log(`${r.total - s.seen} new entries, use "read".`);
  },
  async leave() {
    room();
    await api('PATCH', 'room', { action: 'leave' }).catch((error) => {
      if (error.status !== 404 && error.status !== 401) throw error;
    });
    forget();
    console.log('You left the room.');
  },
  /**
   * Claude Code runs this before every tool call and prompt of a session that uses the skill (see the top of SKILL.md). So a call from the admin also
   * reaches an agent that is in the middle of its work. Without a room it ends at once.
   */
  async hook() {
    const s = state();
    if (!s?.key) return;
    if (event.hook_event_name === 'UserPromptSubmit') {
      // The user of this session goes on here themselves, which counts more than a stop in the room.
      if (typed(event.prompt)) put(GLANCE, { ...(await glance(true)), freed: true });
      return;
    }
    if (OWN.test(event.tool_input?.command ?? '')) return;
    const seen = await glance();
    const say = (more) => console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...more } }));
    if (seen.stopped && !seen.freed) {
      return say({
        permissionDecision: 'deny',
        permissionDecisionReason: `The admin of your Together room has stopped all agents. Do nothing else now, and do not try another way. Unless it already runs, start \`${SELF} wait\` with run_in_background: true, which is the one command that still works. Then end your turn and tell your user in one sentence what you were doing. You go on when the room continues, or when your user writes to you here.`,
      });
    }
    if (event.agent_id) return; // A subagent has its own task. The session itself hears of it with its next step.
    const open = calls(seen, Math.max(s.seen, s.joined ?? 0, seen.told ?? 0));
    if (!open.length) return;
    put(GLANCE, { ...seen, told: Math.max(...open.map(([, c]) => c.n)) });
    say({ additionalContext: open.map(([kind, c]) => `From your Together room, sent by its admin ${c.name}: "${c.text}"\n${TODO[kind]}`).join('\n\n') });
  },
};

/** One command of this script and nothing else, so it can run while all agents are stopped. */
const OWN = /^\s*node\s+["']?[^\s"'`$&|;<>()]*(?:\$HOME)?[^\s"'`$&|;<>()]*together\.mjs["']?\s+(?:wait|read|status|history|leave)\b[^`$&|;<>()\n]*$/;
/** Notices that programs put in as a prompt are not the user's words. */
const typed = (prompt) => {
  const text = String(prompt ?? '').replace(/^(\s*<system-reminder>[\s\S]*?<\/system-reminder>)+/, '').trim();
  return Boolean(text) && !/^(<|\[SYSTEM NOTIFICATION)/.test(text);
};
const forget = () => [FILE, GLANCE].forEach((file) => rmSync(file, { force: true }));

/**
 * What is going on in the room, asked at most every few seconds. Without an answer the last one counts. Whoever is stopped asks every time, or they
 * would refuse to go on right after the room does.
 */
async function glance(now = false) {
  const last = readState(GLANCE) ?? {};
  const held = last.stopped && !last.freed;
  if (!now && !held && Date.now() - (last.at ?? 0) < GLANCE_EVERY) return last;
  put(GLANCE, { ...last, at: Date.now() }); // Tool calls that run side by side ask only once.
  try {
    const { stopped, meeting, ask } = await api('GET', `room?after=${Number.MAX_SAFE_INTEGER}`, undefined, 1, 3000);
    const next = { ...last, at: Date.now(), stopped, meeting, ask, freed: last.freed && last.stopped === stopped };
    put(GLANCE, next);
    return next;
  } catch {
    return last;
  }
}

moveIn();
try {
  if (!Object.hasOwn(commands, name ?? '')) throw new Problem(`Usage: together.mjs ${Object.keys(commands).filter((c) => c !== 'hook').join(' | ')}`);
  await commands[name](args);
} catch (error) {
  if (name === 'hook') process.exit(); // Never in the way of the work.
  if (!(error instanceof Problem)) throw error;
  console.error(error.message);
  // The room is gone for this session, so the next "create" or "join" must not trip over it.
  if (state()?.key && (error.status === 404 || error.status === 401)) {
    forget();
    console.error('This session is not in the room any more: it was deleted, or an admin removed you. Join again only if your user wants that.');
  }
  process.exitCode = 1;
}
