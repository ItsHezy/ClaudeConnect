// Looks for words in everything that was said in the chats: in the transcripts on this PC and in the messages of the app.
// Runs as a process of its own with low priority, only while somebody searches, so nothing else has to wait. Costs no tokens.
import { fork } from 'node:child_process';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { fileURLToPath } from 'node:url';
import { eventsOf } from './live.mjs';
import { Problem } from './lib.mjs';

const MOST = 40; // Places in all.
const PER_CHAT = 6;
const DEEP = 80_000_000; // Bytes from the end of one transcript.
const CHUNK = 4_000_000;
const LONGEST_ROW = 2_000_000; // Longer ones are pictures and the like.

const pattern = (words) => new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'i');
/** The place with a little around it. */
function around(text, find) {
  const at = text.search(find);
  const from = Math.max(0, at - 60);
  return `${from ? '…' : ''}${text.slice(from, at + 140).replace(/\s+/g, ' ').trim()}${text.length > at + 140 ? '…' : ''}`;
}

/** Newest first. */
export function searchIn(path, words, until = Infinity) {
  const find = pattern(words);
  // In the file, quotes and line breaks are written differently.
  const raw = new RegExp(find.source.replaceAll('"', '\\\\"').replaceAll('\\s+', '(?:\\s|\\\\n)+'), 'i');
  const found = [];
  const file = openSync(path, 'r');
  try {
    const { size } = statSync(path);
    let end = size;
    let tail = Buffer.alloc(0); // The end of a row whose start lies in the part before.
    while (end > Math.max(0, size - DEEP) && found.length < PER_CHAT && Date.now() < until) {
      const start = Math.max(0, end - CHUNK);
      const part = Buffer.alloc(end - start);
      readSync(file, part, 0, part.length, start);
      const first = start ? part.indexOf(10) : -1;
      const text = Buffer.concat([part.subarray(first + 1), tail]).toString('utf8');
      if (start && first < 0) {
        tail = part.length + tail.length > LONGEST_ROW * 4 ? Buffer.alloc(0) : Buffer.concat([part, tail]);
        end = start;
        continue;
      }
      tail = start ? part.subarray(0, first + 1) : Buffer.alloc(0);
      end = start;
      if (!raw.test(text)) continue;
      for (const line of text.split('\n').reverse()) {
        if (line.length > LONGEST_ROW || !/"type":"(user|assistant|attachment)"/.test(line) || !raw.test(line)) continue;
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          continue;
        }
        // Texts from the phone are among the messages.
        for (const e of eventsOf(row, [])) {
          if (['text', 'user'].includes(e.k) && find.test(e.t) && found.length < PER_CHAT) found.push({ at: e.at, from: e.k === 'user' ? 'phone' : 'claude', text: around(e.t, find) });
        }
      }
    }
  } finally {
    closeSync(file);
  }
  return found;
}

/** `chats`: [{id, path, messages}], the newest first. `messages`: what the app's own list holds. */
export function search(words, chats, until = Infinity) {
  const find = pattern(words);
  const all = [];
  for (const { id, path, messages = [] } of chats) {
    if (Date.now() > until) break;
    const mine = messages.filter((m) => find.test(m.text)).slice(-PER_CHAT).map((m) => ({ at: m.at, from: m.from, text: around(m.text, find), id: m.id }));
    try {
      // Claude's last words of a turn are in both.
      if (path) for (const hit of searchIn(path, words, until)) if (!mine.some((m) => m.text === hit.text || Math.abs(m.at - hit.at) < 5000)) mine.push(hit);
    } catch {} // Not there any more.
    all.push(...mine.sort((a, b) => b.at - a.at).slice(0, PER_CHAT).map((m) => ({ chat: id, ...m })));
  }
  return { hits: all.sort((a, b) => b.at - a.at).slice(0, MOST), more: all.length > MOST, whole: Date.now() <= until };
}

/** The same in a process of its own. */
export function searchApart(words, chats, patience = 15_000) {
  const q = String(words ?? '').trim();
  if (q.length < 2 || q.length > 100) throw new Problem('Schreib mindestens zwei Zeichen.');
  return new Promise((done, no) => {
    const child = fork(fileURLToPath(import.meta.url), ['--search'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const late = setTimeout(() => child.kill(), patience + 5000);
    child.once('message', (result) => done(result));
    child.once('error', no);
    child.once('exit', () => (clearTimeout(late), no(new Problem('Die Suche hat auf dem PC zu lange gebraucht.'))));
    child.send({ q, chats, patience });
  });
}

if (process.argv[2] === '--search' && process.send) {
  process.once('message', ({ q, chats, patience }) => {
    try {
      setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {}
    process.send(search(q, chats, Date.now() + patience), () => process.exit());
  });
}
