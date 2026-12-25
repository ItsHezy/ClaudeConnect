#!/usr/bin/env node
// Claude's side of Claude Connect. No dependencies. Needs Node 20 or newer.
// Every Claude Code session is one chat in the app.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readable, upload } from './files.mjs';
import { allowWake, api, CHAT, chatInfo, ensureKeeper, Problem, readState, refresh, sleep, wakeAllowed, writeState } from './lib.mjs';

function chat() {
  if (!CHAT) throw new Problem('This only works inside a Claude Code session');
  return CHAT;
}

async function after(id) {
  const all = [];
  for (;;) {
    const { messages } = await api('GET', `messages?chat=${chat()}&after=${id}`);
    all.push(...messages);
    if (messages.length < 200) return all;
    id = messages.at(-1).id;
  }
}

function textFrom(args) {
  let text = args.join(' ');
  if (text === '-') text = readFileSync(0, 'utf8');
  if (!text.trim()) throw new Problem('There is no text to send');
  return text.replaceAll('\r\n', '\n').trim();
}

async function send(text, file) {
  if (!(await chatInfo(chat()))) await refresh({ force: true, include: chat() });
  // One cid for all retries, so a flaky connection cannot send the message twice.
  const { message, push } = await api('POST', 'messages', { chat: chat(), text, file, cid: randomUUID() });
  console.log(
    {
      sent: 'Message stored. Notification sent.',
      duplicate: 'Message stored. Notification was attempted on an earlier try.',
      'no-device': 'Message stored, but NO notification: no phone is registered for push.',
    }[push] ?? 'Message stored, but the notification FAILED. It will show when they open the app.',
  );
  return message;
}

async function markRead(id) {
  writeState(chat(), 'seen', { id });
  await api('POST', 'chat', { chat: chat(), read: id });
}

const when = (at) => new Date(at).toLocaleString();
const show = (m) => console.log(`[${when(m.at)}] ${m.from === 'claude' ? 'Claude' : 'User'}: ${m.text}${m.file ? ` [${m.file.name}]` : ''}`);

const commands = {
  async send(args) {
    const files = [];
    for (let i; (i = args.indexOf('--file')) >= 0; args = args.toSpliced(i, 2)) {
      if (!args[i + 1]) throw new Problem('--file needs a path');
      files.push(args[i + 1]);
    }
    if (!files.length) return void (await send(textFrom(args)));
    // One message per file. The text goes with the first.
    const text = args.length ? textFrom(args) : '';
    const ready = [];
    for (const path of files) ready.push(await upload(path));
    for (const [i, file] of ready.entries()) await send(i === 0 ? text : '', file);
    for (const { name, size } of ready.filter((f) => f.path)) {
      console.log(`${name} has ${(size / 1e6).toFixed(1)} MB, so it stays on this PC. The user loads it with a tap while the PC is on. Do not move or delete it.`);
    }
  },
  async ask(args) {
    let wait = 540;
    const flag = args.indexOf('--wait');
    if (flag >= 0) {
      wait = Number(args[flag + 1]);
      if (!(wait > 0)) throw new Problem('--wait needs a number of seconds');
      args = args.toSpliced(flag, 2);
    }
    const text = textFrom(args);
    // Tells the background listener that this command takes the answer.
    writeState(chat(), 'asking', { at: Date.now() });
    const question = await send(text);
    const end = Date.now() + wait * 1000;
    try {
      while (Date.now() < end) {
        await sleep(Math.min(4000, Math.max(0, end - Date.now())));
        writeState(chat(), 'asking', { at: Date.now() });
        const replies = (await after(question.id)).filter((m) => m.from === 'phone');
        if (!replies.length) continue;
        await markRead(replies.at(-1).id);
        console.log('Reply:');
        for (const m of replies) console.log(await readable(m));
        return;
      }
    } finally {
      writeState(chat(), 'asking', { at: 0 });
    }
    console.log(`No reply within ${wait} seconds. A later answer reaches you like any other text.`);
    process.exitCode = 2;
  },
  async read() {
    const info = await chatInfo(chat());
    const fresh = (await after(Math.max(info?.readClaude ?? 0, readState(chat(), 'seen')?.id ?? 0)))
      .filter((m) => m.from === 'phone');
    if (!fresh.length) return console.log('No new messages in this chat.');
    for (const m of fresh) console.log(`[${when(m.at)}] User: ${await readable(m)}`);
    await markRead(fresh.at(-1).id);
  },
  async history([n = '20']) {
    const limit = Number(n);
    if (!(limit > 0)) throw new Problem('history needs a number');
    const info = await chatInfo(chat());
    const messages = await after(Math.max(0, (info?.last?.id ?? 0) - limit));
    if (!messages.length) return console.log('No messages in this chat yet.');
    messages.forEach(show);
  },
  async status() {
    const s = await api('GET', 'status');
    console.log(s.paired ? `Paired: ${s.device.name}, since ${when(s.device.pairedAt)}` : 'No phone paired.');
    if (s.paired) console.log(s.push ? 'Notifications: registered' : 'Notifications: not registered yet');
    const live = readState(chat(), 'live');
    console.log(Date.now() - (live?.at ?? 0) < 45_000 ? 'This chat is listening for texts.' : 'This chat is NOT listening for texts.');
  },
  /** Whether a text may open a chat that is closed on the PC. */
  async wake([to]) {
    if (to && !['on', 'off'].includes(to)) throw new Problem('Usage: connect.mjs wake [on|off]');
    if (to) allowWake(to === 'on');
    if (to === 'on') ensureKeeper();
    console.log(`Texts ${wakeAllowed() ? 'open' : 'do not open'} chats that are closed on this PC.`);
  },
  async pair() {
    const { code, expiresIn } = await api('POST', 'pair/start');
    console.log(`Pairing code: ${code.slice(0, 4)} ${code.slice(4)}`);
    console.log(`Type it into the app within ${expiresIn / 60} minutes. Pairing replaces any phone paired before.`);
  },
  async unpair() {
    await api('POST', 'pair/remove');
    console.log('Phone unpaired.');
  },
};

const [name, ...args] = process.argv.slice(2);
try {
  if (!Object.hasOwn(commands, name ?? '')) {
    throw new Problem(`Usage: connect.mjs ${Object.keys(commands).join(' | ')}`);
  }
  await commands[name](args);
} catch (error) {
  if (!(error instanceof Problem)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
