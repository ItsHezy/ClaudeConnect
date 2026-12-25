// Files of this PC that the user loads onto their phone. The phone asks for a file and then for its parts, up to four at a time. Each part goes
// through the server and is gone there once the phone has it, so nothing big is stored anywhere in between.
import { closeSync, openSync, readFileSync, readdirSync, readSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, parse, resolve } from 'node:path';
import { CONFIG, Problem, transfer } from './lib.mjs';

/** Vercel ends a request at 4.5 MB. */
export const PART = 3_000_000;
// Every MB of a file costs 2.7 MB of traffic at the database and 2 MB at Vercel. Both are free up to 10 GB a month, and beyond that the whole app stops.
export const MOST = 500_000_000;
const MONTH = 2_000_000_000;
const SPENT = join(dirname(CONFIG), 'loaded.json');

const TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', heic: 'image/heic', avif: 'image/avif',
  svg: 'image/svg+xml',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
  mp3: 'audio/mpeg', wav: 'audio/x-wav', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac',
  pdf: 'application/pdf', epub: 'application/epub+zip', csv: 'text/csv', json: 'application/json', html: 'text/html', md: 'text/markdown',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip', '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar', tar: 'application/x-tar', gz: 'application/gzip',
  apk: 'application/vnd.android.package-archive', glb: 'model/gltf-binary', stl: 'model/stl', '3mf': 'model/3mf',
  ...Object.fromEntries(['txt', 'log', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'kt', 'css', 'yml', 'yaml'].map((e) => [e, 'text/plain'])),
};
const ending = (name) => extname(name).slice(1).toLowerCase();
export const typeOf = (name) => TYPES[ending(name)] ?? 'application/octet-stream';

// What people want to look at, not what programs are made of.
const WORTH = [
  'mp4', 'm4v', 'webm', 'mov', 'mkv', 'avi', 'mp3', 'wav', 'm4a', 'ogg', 'opus', 'flac', 'aac', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic', 'avif',
  'pdf', 'epub', 'csv', 'docx', 'xlsx', 'pptx', 'zip', '7z', 'rar', 'tar', 'gz', 'apk', 'glb', 'stl', '3mf',
];

// ---- What never leaves this PC

const PRIVATE = /(^|\/)(\.env[^/]*|\.npmrc|\.netrc|\.git-credentials|\.claude\.json|id_[a-z0-9]+|[^/]*(credential|secret|token|password)[^/]*|[^/]*\.(pem|key|jks|keystore|p12|pfx|kdbx)|keystore\.properties)$/i;
const PRIVATE_FOLDER = /(^|\/)(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.git|\.claude-connect)\/|\/AppData\/(?!Local\/Temp\/)/i;

/** May hold passwords or keys, going by its name and place. */
export function isPrivate(path) {
  const p = String(path).replaceAll('\\', '/');
  // A picture of a token is a picture.
  return PRIVATE_FOLDER.test(p) || (PRIVATE.test(p) && !/^(image|video|audio)\//.test(typeOf(p)));
}

// ---- Finding a file

/** A whole drive or everything of the user. */
const isHuge = (folder) => folder === parse(folder).root || folder === homedir();

/** A folder and the ones around it. */
function upwards(folder) {
  const all = [resolve(folder)];
  for (let at = dirname(all[0]); all.length < 5 && !isHuge(at); at = dirname(at)) all.push(at);
  return all;
}

const fileAt = (path) => {
  try {
    const s = statSync(path, { throwIfNoEntry: false });
    return s?.isFile() ? s : null;
  } catch {
    return null;
  }
};

/** The full path of a file as Claude or the phone names it: whole, from Git Bash, or starting in one of `roots`. Null when there is none. */
export function locate(name, roots = []) {
  let path = String(name ?? '').trim().replace(/^file:\/\/\/(?=[a-z]:)|^file:\/\//i, '').replace(/^~(?=[\\/])/, () => homedir());
  if (!path || path.length > 400 || /[\0-\x1f]|:\/\//.test(path)) return null;
  if (process.platform === 'win32') path = path.replace(/^\/([a-z])(?=\/)/i, '$1:');
  // Network paths would send this PC's sign-in to whatever computer they name.
  if (/^[\\/]{2}/.test(path)) return null;
  const forms = [path, path.replace(/(:\d+){1,2}$/, '')];
  try {
    forms.push(decodeURIComponent(path));
  } catch {}
  for (const form of new Set(forms)) {
    // Anything else with a colon is not a plain file on Windows.
    if (process.platform === 'win32' && form.replace(/^[a-z]:/i, '').includes(':')) continue;
    const places = isAbsolute(form) ? [resolve(form)] : /^[a-z]:/i.test(form) ? [] : roots.filter(Boolean).flatMap(upwards).map((r) => resolve(r, form));
    const found = places.find(fileAt);
    if (found) return found;
  }
  return null;
}

const about = (path, s) => ({ path, name: basename(path).slice(-120), type: typeOf(path), size: s.size, at: Math.floor(s.mtimeMs) });

// What Claude puts into `code` or a link may have spaces in it. Anywhere else a file name ends with the word.
const MARKED = /\x60([^\x60\n]{3,400})\x60|\]\(<?([^()\n<>]{3,400})>?\)/g;
const LETTER = String.raw`[\p{L}\p{N}_.@~+%\-\\/]`;
const WORD = new RegExp(String.raw`(?<!${LETTER})(?:[a-z]:)?${LETTER}{1,300}\.(?:${WORTH.join('|')})(?!${LETTER.replace('.', '')})`, 'giu');

/** Files on this PC that a text names and that are worth a button on the phone. `cwd` is where Claude was. */
export function filesIn(text, cwd) {
  const all = String(text ?? '');
  const found = new Map();
  const names = [...all.matchAll(MARKED)].map((m) => m[1] ?? m[2]).concat(all.match(WORD) ?? []);
  for (const name of new Set(names.filter((n) => WORTH.includes(ending(n.replace(/(:\d+){1,2}$/, '')))).slice(0, 40))) {
    const path = locate(name, [cwd]);
    const s = path && !isPrivate(path) && fileAt(path);
    if (s?.size) found.set(path.toLowerCase(), about(path, s));
    if (found.size === 6) break;
  }
  return [...found.values()];
}

// ---- Giving it to the phone

const month = () => new Date().toISOString().slice(0, 7);
function spent() {
  try {
    const s = JSON.parse(readFileSync(SPENT, 'utf8'));
    return s.month === month() ? s.bytes : 0;
  } catch {
    return 0;
  }
}
const spend = (bytes) => writeFileSync(SPENT, JSON.stringify({ month: month(), bytes: spent() + bytes }));

const mb = (bytes) => `${(bytes / 1e6).toLocaleString('de-DE', { maximumFractionDigits: bytes < 1e7 ? 1 : 0 })} MB`;

function allowed(name, roots) {
  const path = locate(name, roots);
  if (!path) throw new Problem('Diese Datei gibt es auf dem PC nicht mehr.');
  let real = path;
  try {
    real = realpathSync.native(path);
  } catch {}
  if (isPrivate(path) || isPrivate(real)) throw new Problem('Hier könnten Passwörter oder Schlüssel drinstehen, deshalb bleibt die Datei auf deinem PC.');
  return path;
}

/** What the phone has to know before it starts. */
export function offer(name, roots) {
  const path = allowed(name, roots);
  const s = fileAt(path);
  if (!s?.size) throw new Problem('Die Datei ist leer.');
  if (s.size > MOST) throw new Problem(`Die Datei hat ${mb(s.size)}. Aufs Handy gehen höchstens ${mb(MOST)}.`);
  const left = MONTH - spent();
  if (s.size > left) throw new Problem(`Diesen Monat gehen noch ${mb(Math.max(0, left))} aufs Handy, die Datei hat ${mb(s.size)}. Mehr macht der kostenlose Server nicht mit.`);
  return { ...about(path, s), part: PART };
}

/** Puts part `n` on the server, under the id of the order. `was`: when the file was last changed, as `offer` said. An order's own `at` is when it was given. */
export async function givePart({ id, path: name, size, was, n }) {
  const path = allowed(name, []);
  const s = fileAt(path);
  if (s?.size !== size || Math.floor(s.mtimeMs) !== was) return { changed: true };
  if (!Number.isSafeInteger(n) || n < 0 || n * PART >= size) throw new Problem('Diesen Teil gibt es nicht.');
  if (spent() + PART > MONTH + MOST) throw new Problem('Für diesen Monat ist Schluss. Mehr macht der kostenlose Server nicht mit.');
  const bytes = Buffer.alloc(Math.min(PART, size - n * PART));
  const file = openSync(path, 'r');
  try {
    if (readSync(file, bytes, 0, bytes.length, n * PART) !== bytes.length) return { changed: true };
  } finally {
    closeSync(file);
  }
  try {
    await transfer('PUT', `file?id=${encodeURIComponent(id)}&once=1`, bytes);
  } catch {
    throw new Problem('Dein PC kommt gerade nicht zum Server durch.');
  }
  spend(bytes.length);
  return { bytes: bytes.length };
}

// ---- Looking around

/** Files in a folder, newest first. */
export function filesOf(folder) {
  const all = [];
  for (const d of readdirSync(folder, { withFileTypes: true }).slice(0, 5000)) {
    const path = join(folder, d.name);
    if (d.isDirectory() || d.name.startsWith('.') || isPrivate(path)) continue;
    const s = fileAt(path);
    if (s?.size) all.push(about(path, s));
  }
  return all.sort((a, b) => b.at - a.at);
}

const SKIP = /^(\.|\$)|^(node_modules|intermediates|venv|__pycache__|vendor|target|site-packages|System Volume Information)$/i;

/** The newest files worth looking at anywhere in a folder, as far as a short search finds them. */
export async function newestIn(folder) {
  const end = Date.now() + 1500;
  let best = [];
  let level = isHuge(resolve(folder)) ? [] : [resolve(folder)];
  for (let depth = 0; depth < 6 && level.length; depth++) {
    const next = [];
    for (const at of level) {
      if (Date.now() > end) return best;
      const entries = await readdir(at, { withFileTypes: true }).catch(() => []);
      const files = [];
      for (const d of entries) {
        if (d.isDirectory()) SKIP.test(d.name) || next.push(join(at, d.name));
        else if (WORTH.includes(ending(d.name)) && !isPrivate(join(at, d.name))) files.push(join(at, d.name));
      }
      const seen = await Promise.all(files.slice(0, 500).map((path) => stat(path).then((s) => about(path, s), () => null)));
      best = [...best, ...seen.filter((f) => f?.size)].sort((a, b) => b.at - a.at).slice(0, 8);
    }
    level = next;
  }
  return best;
}
