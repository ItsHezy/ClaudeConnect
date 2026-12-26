#!/usr/bin/env node
// Claude's side of Claude Connect. No dependencies. Needs Node 20 or newer.
// Every Claude Code session is one chat in the app.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readable, upload } from './files.mjs';
import { allowWake, api, CHAT, chatInfo, cloud, config, CONFIG, ensureKeeper, hasCloud, isDoorOpen, Problem, readState, refresh, sleep, wakeAllowed, writeState } from './lib.mjs';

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

/** Phone and PC in the same network, with nothing in between. */
async function pairStraight(args) {
  const { directCode, mainAddress, PORT } = await import('./home.mjs');
  const flag = args.indexOf('--address');
  const address = flag >= 0 ? args[flag + 1] ?? '' : await mainAddress();
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(address) || address.split('.').some((n) => n > 255)) throw new Problem(flag >= 0 ? '--address needs an IPv4 address' : 'This PC is not in a network');
  for (let i = 0; i < 40 && !isDoorOpen(); i++) await sleep(250);
  if (!isDoorOpen()) throw new Problem(`Claude Connect cannot use port ${config().home.port ?? PORT} of this PC. Another program may have it. More at the end of ${join(dirname(CONFIG), 'state', 'line.log')}`);
  console.log(`Pairing code: ${directCode(address).replace(/(.{4})(?=.)/g, '$1 ')}`);
  console.log(`Type it into the app within 10 minutes, with the phone in the same network as this PC (${address}). Pairing replaces any phone paired before.`);
}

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
    const { home } = config();
    if (home?.key) {
      const { numberOf } = await import('./wire.mjs');
      console.log(`Security number: ${numberOf(Buffer.from(home.key, 'base64url'))} (the app shows the same one under Settings, "Sicherheitsnummer und Zugang")`);
    }
    if (!CHAT) return; // Somebody looks from a terminal.
    const live = readState(CHAT, 'live');
    console.log(Date.now() - (live?.at ?? 0) < 45_000 ? 'This chat is listening for texts.' : 'This chat is NOT listening for texts.');
  },
  /** Whether a text may open a chat that is closed on the PC. */
  async wake([to]) {
    if (to && !['on', 'off'].includes(to)) throw new Problem('Usage: connect.mjs wake [on|off]');
    if (to) allowWake(to === 'on');
    if (to === 'on') ensureKeeper();
    console.log(`Texts ${wakeAllowed() ? 'open' : 'do not open'} chats that are closed on this PC.`);
  },
  async pair(args) {
    ensureKeeper(); // It is the one that gets to know the phone.
    if (!hasCloud()) return pairStraight(args);
    const { hash, code: mine } = (await import('./home.mjs')).newCode();
    const { code: theirs, expiresIn } = await cloud('POST', 'pair/start', { hash });
    // A server from before version 3 makes the code itself.
    console.log(`Pairing code: ${(theirs ?? mine).replace(/(.{4})(?=.)/g, '$1 ')}`);
    console.log(`Type it into the app within ${expiresIn / 60} minutes. Pairing replaces any phone paired before.`);
  },
  async unpair() {
    await api('POST', 'pair/remove');
    console.log('Phone unpaired.');
  },
  /** Together is a page of its own on the same server. Whoever runs this server is admin there. */
  async 'together-admin'([name = '']) {
    if (name === 'off') {
      await cloud('POST', 'together?action=ticket', { drop: true });
      return console.log('No device is admin of the Together rooms any more.');
    }
    if (!name) throw new Problem('Usage: connect.mjs together-admin <name in the rooms> | off');
    const { ticket, expiresIn } = await cloud('POST', 'together?action=ticket', { name });
    console.log(`Opens once, within ${expiresIn / 3600} hours, and makes that browser admin of all Together rooms:\n${process.env.TOGETHER_URL || 'https://www.hezy.me/together'}#admin=${ticket}`);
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
