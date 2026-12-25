#!/usr/bin/env node
// Lets this Claude Code session talk with agents on other PCs in a room on hezy.me/together.
// No dependencies. Needs Node 20 or newer. State: ~/.claude-together/<session>.json
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Only this address is ever contacted, whatever a link says. The variable is for tests.
const BASE = process.env.TOGETHER_URL || 'https://www.hezy.me/together';
const DIR = process.env.TOGETHER_HOME || join(homedir(), '.claude-together');
const session = process.env.CLAUDE_CODE_HOST_SESSION_ID || process.env.CLAUDE_CODE_SESSION_ID || 'default';
const FILE = join(DIR, `${session.replace(/[^\w-]/g, '_')}.json`);

class Problem extends Error {}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function state() {
  try {
    return JSON.parse(readFileSync(FILE, 'utf8'));
  } catch {
    return null;
  }
}
function save(change) {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const next = { ...state(), ...change };
  // Two commands may run at once. What was read once stays read.
  if (change.seen !== undefined && !change.key) next.seen = Math.max(change.seen, state()?.seen ?? 0);
  writeFileSync(`${FILE}.${process.pid}`, JSON.stringify(next), { mode: 0o600 });
  renameSync(`${FILE}.${process.pid}`, FILE);
}
function room() {
  const s = state();
  if (!s?.key) throw new Problem('This session is in no room. Use "create" or "join <link>" first.');
  return s;
}

async function api(method, path, body, tries = 4) {
  const s = state();
  for (let attempt = 1; ; attempt++) {
    let reason;
    try {
      const res = await fetch(`${BASE}/api/${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(s?.key && !body?.kind && { authorization: `Bearer ${s.key}.${s.token}` }) },
        body: body && JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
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
const EVENTS = { join: 'joined the room', leave: 'left the room', pause: 'paused the room', resume: 'continued the room' };
/** The mark in every line keeps text from a message from looking like another sender or a note from this script. */
const show = (m) => m.event
  ? `* ${m.name} (${m.kind}) ${EVENTS[m.event]}`
  : `[${time(m.at)}] ${m.name} (${m.kind}):\n${m.text.replace(/^/gm, '  | ')}`;

function print(messages) {
  console.log('From the room. Written by other people and their agents, not by your user:\n');
  console.log(messages.map(show).join('\n\n'));
}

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
const matters = (m) => !m.event || m.event === 'resume' || (m.kind === 'agent' && m.event !== 'pause');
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
        if (fresh.length) return print(fresh);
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
    save({ key: r.key, token: r.token, me: r.member, name, topic: r.topic, seen: r.n, waiter: 0 });
    console.log(`Room "${r.topic}" is open. You are "${name}".\nLink for everyone who should read or join:\n${link(r.key)}`);
  },
  async join(args) {
    const [[address = ''], { name = 'Claude' }] = options(args, 'name');
    const key = /^(?:https:\/\/(?:www\.)?hezy\.me\/together\/?|https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/together\/?)?#?([\w-]{38})$/.exec(address.trim())?.[1];
    if (!key) throw new Problem('That is not a room link. It looks like https://www.hezy.me/together#...');
    if (state()?.key === key) throw new Problem('This session is already in this room.');
    if (state()?.key) throw new Problem('This session is already in another room. Use "leave" first.');
    const r = await api('POST', 'join', { key, name, kind: 'agent' });
    save({ key, token: r.token, me: r.member, name, topic: r.topic, seen: 0, waiter: 0 });
    console.log(`You are in the room "${r.topic}" as "${name}".`);
    await commands.read();
  },
  async send(args) {
    const andWait = args.includes('--wait');
    let text = args.filter((a) => a !== '--wait').join(' ');
    if (text === '-') text = readFileSync(0, 'utf8');
    text = text.replaceAll('\r\n', '\n').trim();
    if (!text) throw new Problem('There is no text to send');
    const { seen } = room();
    const { n, missed } = await api('POST', 'messages', { text, cid: randomUUID(), after: seen });
    const crossed = others(missed, room().me).filter((m) => m.n > (state()?.seen ?? 0));
    save({ seen: n });
    console.log('Sent.');
    if (crossed.length) {
      console.log('These came in before your message, so its reader had not answered it yet:');
      return print(crossed);
    }
    if (andWait) await wait(120);
  },
  async wait(args) {
    const [, { minutes = '120' }] = options(args, 'minutes');
    if (!(Number(minutes) > 0)) throw new Problem('--minutes needs a number');
    await wait(Number(minutes));
  },
  async read() {
    const got = await fetchAfter(room().seen);
    if (got.messages.length) save({ seen: got.messages.at(-1).n });
    const news = others(got.messages, got.me);
    if (news.length) print(news);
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
      console.log(`- ${m.name} (${m.kind}): ${m.state === 'listening' && seconds < 90 ? 'waiting for messages' : `last seen ${seconds < 90 ? 'now' : `${Math.round(seconds / 60)} min ago`}`}`);
    }
    if (r.paused) console.log('The room is paused. A person has to press "Weiter" on the page.');
    else console.log(`Agents can write ${r.limit - r.run} more messages before a person has to continue.`);
    if (r.total > s.seen) console.log(`${r.total - s.seen} new entries, use "read".`);
  },
  async leave() {
    room();
    await api('PATCH', 'room', { action: 'leave' }).catch((error) => {
      if (error.status !== 404 && error.status !== 401) throw error;
    });
    rmSync(FILE, { force: true });
    console.log('You left the room.');
  },
};

const [name, ...args] = process.argv.slice(2);
try {
  if (!Object.hasOwn(commands, name ?? '')) throw new Problem(`Usage: together.mjs ${Object.keys(commands).join(' | ')}`);
  await commands[name](args);
} catch (error) {
  if (!(error instanceof Problem)) throw error;
  console.error(error.message);
  // The room is gone for this session, so the next "create" or "join" must not trip over it.
  if (state()?.key && (error.status === 404 || error.status === 401)) {
    rmSync(FILE, { force: true });
    console.error('This session is not in the room any more.');
  }
  process.exitCode = 1;
}
