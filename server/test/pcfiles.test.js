// What the PC gives to the phone, with real files in a temporary folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startDev } from '../dev.mjs';

const root = mkdtempSync(join(tmpdir(), 'cc-files-'));
const work = join(root, 'work', 'app');
const CLAUDE = 'c'.repeat(43);
const bytes = Buffer.from(Array.from({ length: 6_500_000 }, (_, i) => (i * 31 + (i >> 9)) % 256));
let server;
let phone;
let pc;

before(async () => {
  mkdirSync(join(work, 'out'), { recursive: true });
  mkdirSync(join(work, 'node_modules', 'x'), { recursive: true });
  mkdirSync(join(root, '.ssh'));
  const put = (path, content = 'x', age = 0) => {
    writeFileSync(join(root, path), content);
    utimesSync(join(root, path), Date.now() / 1000 - age, Date.now() / 1000 - age);
  };
  put('work/app/out/film.mp4', bytes, 10);
  put('work/app/out/mein bild.png', 'x', 100);
  put('work/app/notes.md', 'x', 50);
  put('work/app/.env', 'A=1');
  put('work/app/api-token.txt');
  put('work/app/token.png', 'x', 200);
  put('work/app/node_modules/x/logo.png');
  put('work/plan.pdf', 'x', 5);
  put('.ssh/config');
  server = await startDev({ env: { CLAUDE_TOKEN: CLAUDE } });
  process.env.CLAUDE_CONNECT_CONFIG = join(root, 'config.json');
  put('config.json', JSON.stringify({ url: server.url, token: CLAUDE }));
  const post = async (path, token, body) => (await fetch(`${server.url}/api/${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body ?? {}) })).json();
  const { code } = await post('pair/start', CLAUDE);
  phone = (await post('pair/finish', '', { code, device: 'Test' })).token;
  pc = await import('../../skill/text-me/pcfiles.mjs');
});
after(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const names = (text) => pc.filesIn(text, work).map((f) => f.name);

test('files a text names are found, however they are written', () => {
  assert.deepEqual(names('Fertig: `out/film.mp4` ist da.'), ['film.mp4']);
  assert.deepEqual(names('Fertig: out/film.mp4.'), ['film.mp4']);
  assert.deepEqual(names('**out/film.mp4** (6 MB)'), ['film.mp4']);
  assert.deepEqual(names('[Film](out/film.mp4) und [Bild](<out/mein bild.png>)'), ['film.mp4', 'mein bild.png']);
  assert.deepEqual(names('`out/mein bild.png`, `out\\film.mp4`, `out/film.mp4:3`'), ['mein bild.png', 'film.mp4']);
  assert.deepEqual(names('[x](out/mein%20bild.png)'), ['mein bild.png']);
  assert.deepEqual(names('`ffmpeg -i roh.mp4 out/film.mp4`'), ['film.mp4']);
  assert.deepEqual(names(join(work, 'out', 'film.mp4')), ['film.mp4']);
  assert.deepEqual(names('Der Plan liegt eins höher: `plan.pdf`'), ['plan.pdf']);
  const [film] = pc.filesIn('out/film.mp4', work);
  assert.equal(film.path, join(work, 'out', 'film.mp4'));
  assert.deepEqual([film.type, film.size, film.at], ['video/mp4', bytes.length, Math.floor(statSync(film.path).mtimeMs)]);
});

test('what is no file here, no result or not harmless gets no button', () => {
  assert.deepEqual(names('https://example.com/out/film.mp4 und out/fehlt.mp4 und film.mp4s'), []);
  assert.deepEqual(names('`notes.md`, `.env`, `api-token.txt`'), []);
  assert.deepEqual(names('//server/share/film.mp4 `\\\\server\\share\\film.mp4`'), []);
  assert.deepEqual(names('a'.repeat(200_000)), []);
  assert.deepEqual(names('token.png'), ['token.png']);
});

test('secrets stay on the PC', () => {
  for (const path of [join(work, '.env'), join(work, 'api-token.txt'), join(root, '.ssh', 'config'), '.env']) {
    assert.throws(() => pc.offer(path, [work]), /Passwörter/);
  }
  assert.throws(() => pc.offer(join(work, 'fehlt.mp4'), [work]), /nicht mehr/);
  assert.throws(() => pc.offer('\\\\server\\share\\film.mp4', [work]), /nicht mehr/);
  assert.throws(() => pc.offer(work, []), /nicht mehr/);
});

test('a file arrives in parts exactly as it is on the PC', async () => {
  const file = pc.offer('out/film.mp4', [work]);
  const got = [];
  for (let n = 0; n * file.part < file.size; n++) {
    const id = `part-0123456789-${n}`;
    assert.deepEqual(await pc.givePart({ ...file, at: Date.now(), was: file.at, id, n }), { bytes: Math.min(file.part, file.size - n * file.part) });
    const res = await fetch(`${server.url}/api/file?id=${id}&once=1`, { headers: { authorization: `Bearer ${phone}` } });
    got.push(Buffer.from(await res.arrayBuffer()));
  }
  assert.equal(got.length, 3);
  assert.ok(Buffer.concat(got).equals(bytes));
  await assert.rejects(pc.givePart({ ...file, was: file.at, id: 'part-0123456789-9', n: 3 }), /nicht/);
  assert.deepEqual(await pc.givePart({ ...file, was: file.at - 1, id: 'part-0123456789-9', n: 0 }), { changed: true });
});

test('there is a limit for each month, so the free server does not stop', () => {
  const spent = join(root, 'loaded.json');
  const now = JSON.parse(readFileSync(spent, 'utf8'));
  assert.equal(now.bytes, bytes.length);
  writeFileSync(spent, JSON.stringify({ ...now, bytes: 1_998_000_000 }));
  assert.throws(() => pc.offer('out/film.mp4', [work]), /noch 2 MB aufs Handy, die Datei hat 6,5 MB/);
  writeFileSync(spent, JSON.stringify({ month: '2020-01', bytes: 1_998_000_000 }));
  assert.equal(pc.offer('out/film.mp4', [work]).size, bytes.length);
});

test('a folder shows its files, and the newest ones below it', async () => {
  assert.deepEqual(pc.filesOf(work).map((f) => f.name), ['notes.md', 'token.png']);
  assert.deepEqual((await pc.newestIn(work)).map((f) => f.name), ['film.mp4', 'mein bild.png', 'token.png']);
  assert.deepEqual(await pc.newestIn('/'), []);
});

test('a new folder is made once, only with a proper name and only where one can be', async () => {
  const { carryOut } = await import('../../skill/text-me/pocket.mjs');
  const make = (path, name) => carryOut({ kind: 'mkdir', path, name }, {});
  const made = await make(join(root, 'work'), ' Mein Spiel ');
  assert.deepEqual(made, { path: join(root, 'work', 'Mein Spiel'), name: 'Mein Spiel', trusted: true });
  assert.ok(statSync(made.path).isDirectory());
  assert.deepEqual(await make(join(root, 'work'), 'Mein Spiel'), made); // Still empty: the answer may have got lost.
  writeFileSync(join(made.path, 'a.txt'), 'x');
  await assert.rejects(make(join(root, 'work'), 'Mein Spiel'), /gibt es dort schon/);
  for (const name of ['', '..', 'a/b', 'a\\b', 'x:y', 'con', 'ende.']) await assert.rejects(make(join(root, 'work'), name), /Name geht/);
  await assert.rejects(make(join(root, 'nirgends'), 'x'), /gibt es auf dem PC nicht/);
});
