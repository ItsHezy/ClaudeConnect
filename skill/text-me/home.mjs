// This PC as the server and database of Claude Connect. The keeper runs the server's own code here (server/api) with the database next to it
// (store.mjs), and the phone reaches it over an encrypted line (wire.mjs). The server on the web only passes on what it cannot read.
// Other processes on this PC, such as connect.mjs and the hooks, ask the keeper on 127.0.0.1 with the token from config.json.
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { cloud, config, CONFIG, hasCloud, note, readPairing, saveConfig, saveDoor, saveInside, setDirect, sleep, writePairing } from './lib.mjs';
import { openStore } from './store.mjs';
import { ecdh, numberOf, openWire, proofOf, secretFrom } from './wire.mjs';

const FOLDER = dirname(CONFIG);
const DATABASE = join(FOLDER, 'db.sqlite');
const BACKUP = join(FOLDER, 'backup-cloud.json'); // What the server had when the chats moved here.
export const PORT = 47800;
const ROUTES = ['messages', 'sync', 'chat', 'ask', 'pc', 'file', 'push', 'status', 'pair/remove'];

/** In the skill the server's code lies next to this file, in the project two folders up. */
const code = [new URL('server/', import.meta.url), new URL('../../server/', import.meta.url)].find((u) => existsSync(new URL('api/pc.js', u)));
const load = (name) => import(new URL(name, code));

// ---- Where this PC can be reached

/** Its addresses in the local network. Those of virtual machines lead nowhere. */
const localAddresses = () => Object.entries(networkInterfaces())
  .filter(([name]) => !/vethernet|wsl|docker|virtualbox|vmware|hyper-v|loopback/i.test(name))
  .flatMap(([, list]) => list.filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => a.address));

/** The one this PC uses itself. Nothing is sent for this, Windows only says which way it would go. */
export const mainAddress = () => new Promise((done) => {
  const socket = createSocket('udp4');
  const end = (address) => {
    socket.close();
    done(address || localAddresses()[0] || '');
  };
  socket.on('error', () => end(''));
  socket.connect(53, '1.1.1.1', () => end(socket.address().address));
});

/** A FRITZ!Box says in the local network which address it has on the internet. */
async function publicAddress(local) {
  const router = local.replace(/\.\d+$/, '.1');
  const body = '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>' +
    '<u:GetExternalIPAddress xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1"/></s:Body></s:Envelope>';
  const res = await fetch(`http://${router}:49000/igdupnp/control/WANIPConn1`, {
    method: 'POST', body, signal: AbortSignal.timeout(3000),
    headers: { 'content-type': 'text/xml; charset="utf-8"', soapaction: '"urn:schemas-upnp-org:service:WANIPConnection:1#GetExternalIPAddress"' },
  });
  return (await res.text()).match(/<NewExternalIPAddress>([\d.]+)</)?.[1] ?? '';
}
const isOpen = (host, port) => new Promise((done) => {
  const socket = connect({ host, port, timeout: 2500 });
  const end = (yes) => (socket.destroy(), done(yes));
  socket.on('connect', () => end(true)).on('timeout', () => end(false)).on('error', () => end(false));
});

// ---- The server's code on this PC

/** The database and the server's functions on top of it. Throws while an older keeper still has the database. */
async function openServer({ database, tell, onUnpair }) {
  const store = await openStore(database);
  try {
    const [{ useStore }, { known }, { useBell }, { useKeys, pushBack }, ...handlers] = await Promise.all(
      [...['redis', 'auth', 'bell', 'push'].map((n) => `lib/${n}.js`), ...ROUTES.map((r) => `api/${r}.js`)].map(load),
    );
    useStore(store);
    useKeys(config().home.vapid);
    useBell(tell);
    const routes = Object.fromEntries(ROUTES.map((r, i) => [r, handlers[i]]));

    /** Runs one request of 'phone' or 'claude'. */
    const run = async (role, method, path, body, type) => {
      const handler = routes[path.split('?')[0]]?.[method];
      if (!handler) return Response.json({ error: 'Not found' }, { status: 404 });
      const request = new Request(`http://pc/api/${path}`, { method, headers: { 'content-type': type || 'application/json' }, body: method === 'GET' || !body?.length ? undefined : body });
      known.set(request, role);
      const res = await handler(request);
      if (path === 'pair/remove' && res.ok) setTimeout(onUnpair, 300); // The answer first.
      return res;
    };

    // For the other processes on this PC.
    const token = Buffer.from(`Bearer ${config().token}`);
    const inside = createServer(async (req, res) => {
      const given = Buffer.from(req.headers.authorization ?? '');
      if (given.length !== token.length || !timingSafeEqual(given, token)) return void res.writeHead(401).end('{"error":"Not authorized"}');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const answer = await run('claude', req.method, req.url.replace(/^\/api\//, ''), Buffer.concat(chunks), req.headers['content-type']);
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      res.end(Buffer.from(await answer.arrayBuffer()));
    });
    await new Promise((done, no) => inside.once('error', no).listen(0, '127.0.0.1', done));
    saveInside({ port: inside.address().port, pid: process.pid });
    setDirect((method, path, { headers, body } = {}) => run('claude', method, path, body, headers?.['content-type']));

    return {
      run, store, pushBack,
      async close() {
        setDirect(null);
        saveInside(null);
        inside.closeAllConnections();
        inside.close();
        store.close();
      },
    };
  } catch (error) {
    store.close();
    throw error;
  }
}

/**
 * Listens for the phone and, once it has joined, is the server. `ring(data)` hears what is meant for the PC. `onMove(state)`: 'start', 'done' or
 * 'failed' while the chats move from the server on the web to this PC.
 */
export async function startHome({ ring, onMove = () => {}, database = DATABASE, pause }) {
  let server = null;
  let closed = false;
  const isOn = () => Boolean(config().home?.on);
  const door = () => config().home?.port ?? PORT;

  // Addresses the phone may try.
  let doors = { local: [], outside: '' };
  const addresses = () => [...doors.local, doors.outside].filter(Boolean);
  async function lookForDoors() {
    if (!isOn()) return;
    const local = localAddresses();
    const outside = local.length ? await publicAddress(local[0]).catch(() => '') : '';
    const isIn = outside && await isOpen(outside, door());
    const before = JSON.stringify(addresses());
    doors = { local: local.map((a) => `${a}:${door()}`), outside: isIn ? `${outside}:${door()}` : '' };
    if (JSON.stringify(addresses()) !== before) wire.say(JSON.stringify({ doors: addresses() }));
    await tellDoors();
  }
  /** The router can give this PC another address. With no server in between, only a notification still finds the phone then. */
  async function tellDoors() {
    const now = JSON.stringify(addresses());
    if (hasCloud() || !server || !doors.local.length || !config().home.phone || now === config().home.told) return;
    if ((await server.pushBack(addresses())) === 'sent') saveConfig({ home: { ...config().home, told: now } });
  }
  let rounds = 0;
  const looking = setInterval(() => {
    const moved = JSON.stringify(localAddresses().map((a) => `${a}:${door()}`)) !== JSON.stringify(doors.local);
    if (moved || ++rounds % 10 === 0) lookForDoors().catch(() => {});
  }, 60_000);
  looking.unref();

  async function settle() {
    if (server || !isOn()) return;
    if (!config().home.vapid) saveConfig({ home: { ...config().home, vapid: (await load('lib/webpush.js')).generateKeys() } });
    for (let tries = 0; !server && !closed; tries++) {
      try {
        server = await openServer({ database, onUnpair, tell: (role, data) => (role === 'phone' ? wire.say(data) : (ring(data), true)) });
      } catch (error) {
        // The keeper from before an update is just closing it.
        if (!/locked|busy/i.test(error.message) || tries > 200) throw error;
        await sleep(300);
      }
    }
    if (closed) return server?.close();
    doors.local = localAddresses().map((a) => `${a}:${door()}`);
    wire.listen(door());
    const { phone } = config().home;
    if (phone) server.store(['SET', 'cc:phone', JSON.stringify({ tokenHash: '', name: phone.name, pairedAt: phone.at })]);
    lookForDoors().catch(() => {});
  }

  /** A phone has proven that it has a new secret. For the first one, the chats move here before it gets an answer. */
  async function join({ secret, name }) {
    const phone = { name, at: Date.now() };
    const key = secret.toString('base64url');
    if (isOn()) {
      wire.hangUp();
      saveConfig({ home: { ...config().home, key, phone } });
      server?.store(['DEL', 'cc:push']);
      server?.store(['SET', 'cc:phone', JSON.stringify({ tokenHash: '', name, pairedAt: phone.at })]);
    } else {
      onMove('start');
      try {
        const count = await moveIn(database);
        saveConfig({ home: { ...config().home, on: true, key, phone } });
        await settle();
        note(`Chats liegen jetzt auf diesem PC (${count} Einträge)`);
        onMove('done');
      } catch (error) {
        note(`Umzug auf diesen PC: ${error?.message ?? error}`);
        onMove('failed');
        throw error;
      }
      // Only now that everything is here and in use.
      if (hasCloud()) await cloud('POST', 'pc', { move: { clear: true } }).catch((error) => note(`Alte Daten im Netz: ${error.message}`));
    }
    note(`Handy verbunden: ${name}`);
  }
  async function onUnpair() {
    wire.hangUp();
    const { key, phone, ...rest } = config().home;
    saveConfig({ home: rest });
    await cloud('POST', 'pair/remove').catch(() => {});
  }

  const wire = openWire({
    ...makeJoining(join), note, pause, onListen: saveDoor,
    // With the key for notifications, because this PC may have another one than the server the phone was paired with.
    hello: () => ({ doors: addresses(), vapid: config().home?.vapid?.publicKey }),
    relay: async (text) => (await cloud('POST', 'pc', { wire: text }, 2)).ok,
    async answer({ m, p, t, body }) {
      if (!server) return { s: 503, t: 'application/json', body: Buffer.from('{"error":"Der PC startet gerade"}') };
      const res = await server.run('phone', m, String(p), body, t);
      return { s: res.status, t: res.headers.get('content-type'), body: Buffer.from(await res.arrayBuffer()) };
    },
  });

  settle().catch((error) => note(`Datenbank: ${error?.message ?? error}`));
  return {
    /** Whether this process is the server now. */
    on: () => Boolean(server),
    heard: (text) => wire.heard(text),
    way: () => wire.way(),
    messages: () => server?.store,
    /** The PC was off or asleep. The phone then sends what it could not get rid of. */
    async back() {
      for (const pause of [6000, 30_000]) {
        await sleep(pause); // The network needs a moment as well.
        if (closed || !server || (await server.pushBack()) !== 'failed') return;
      }
    },
    about: () => ({
      on: isOn(), way: wire.way(), open: Boolean(doors.outside), port: door(), local: doors.local.map((a) => a.split(':')[0]),
      number: config().home?.key ? numberOf(Buffer.from(config().home.key, 'base64url')) : '',
    }),
    async close() {
      closed = true;
      clearInterval(looking);
      await wire.close();
      await server?.close();
      server = null;
    },
  };
}

// ---- Getting to know a phone

const PAIR_MS = 10 * 60_000;
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // Without what looks alike.

const letters = (count) => Array.from({ length: count }, () => LETTERS[randomInt(LETTERS.length)]).join('');

/**
 * A code for a PC without a server on the web: seven letters say where the PC is, the other nine are the secret. The number behind the first
 * seven is the address plus a check digit from 0 to 5, so that the app notices most slips. Wire.kt reads it.
 */
export function directCode(address) {
  const secret = letters(9);
  const parts = address.split('.').map(Number);
  const check = [...parts, ...[...secret].map((l) => LETTERS.indexOf(l))].reduce((sum, n, i) => (sum * 7 + n + i) % 65_521, 0) % 6;
  let number = parts.reduce((sum, n) => sum * 256 + n, 0) + check * 2 ** 32;
  let front = '';
  for (let i = 0; i < 7; i++) {
    front = LETTERS[number % LETTERS.length] + front;
    number = Math.floor(number / LETTERS.length);
  }
  writePairing({ straight: secret, until: Date.now() + PAIR_MS, tries: 0 });
  return front + secret;
}

/** A new code. The server gets the first half, so it knows which phone may knock. The second half stays between the two. */
export function newCode() {
  const code = letters(12);
  writePairing({ secret: code.slice(6), until: Date.now() + PAIR_MS, tries: 0 });
  return { code, hash: createHash('sha256').update(code.slice(0, 6)).digest('hex') };
}

/**
 * The phone sends its key, the PC answers with its own, and both have the same secret. It only counts once the phone has used it.
 * With a code, nobody in between can take part. Without one it works once: for the phone that was paired before the chats moved to this PC.
 * `c`: 1 when the phone has the second half of a code from `newCode`, 2 when it has one from `directCode`. Only that one works straight.
 */
function makeJoining(join) {
  let fresh = []; // Secrets that a phone has not used yet.
  let joining = null;
  return {
    secrets: () => [...(config().home?.key ? [Buffer.from(config().home.key, 'base64url')] : []), ...fresh.filter((f) => f.until > Date.now()).map((f) => f.secret)],
    async enrol({ k, d, c }, straight) {
      const pairing = readPairing();
      const code = c === 2 ? pairing?.straight : pairing?.secret;
      if (straight !== (c === 2)) return { e: 'closed' };
      if (c ? !(code && pairing.until > Date.now() && pairing.tries < 10) : config().home?.key || config().home?.on) return { e: 'closed' };
      if (c) writePairing({ ...pairing, tries: pairing.tries + 1 });
      const phone = Buffer.from(String(k), 'base64url');
      const mine = ecdh();
      const secret = secretFrom(mine.with(phone), phone, mine.key, c ? code : '');
      fresh = [...fresh.slice(-2), { secret, name: String(d ?? 'Android').slice(0, 60), until: Date.now() + PAIR_MS }];
      return { k: mine.key.toString('base64url'), m: proofOf(secret, phone, mine.key).toString('base64url') };
    },
    async accept(secret) {
      const mine = fresh.find((f) => f.secret.equals(secret));
      if (!mine) return;
      // The phone knocks again while it waits.
      joining ??= join(mine).then(() => {
        fresh = [];
        writePairing(null);
      }).finally(() => (joining = null));
      await joining;
    },
  };
}

// ---- Moving in

/** Copies everything from the server's database into the one on this PC and makes sure that it arrived. */
async function moveIn(database) {
  const { keys } = await cloud('POST', 'pc', { move: { list: true } });
  const got = {};
  // The index last: it says up to where the others are complete.
  const rest = keys.filter((k) => k !== 'cc:index' && !/^cc:(p|r|t):/.test(k));
  const queue = [...rest];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let key; (key = queue.pop()); ) got[key] = await cloud('POST', 'pc', { move: { key } });
  }));
  if (keys.includes('cc:index')) got['cc:index'] = await cloud('POST', 'pc', { move: { key: 'cc:index' } });
  writeFileSync(BACKUP, JSON.stringify(got));
  // What was started before and did not finish.
  if (existsSync(database)) renameSync(database, `${database}.old`);
  for (const end of ['-wal', '-shm']) rmSync(database + end, { force: true });
  const store = await openStore(database);
  try {
    for (const [key, entry] of Object.entries(got)) store.take(key, entry);
  } finally {
    store.close();
  }
  // Looked at again from the file, before anything is deleted.
  const check = await openStore(database);
  try {
    for (const [key, { kind, value, ttl }] of Object.entries(got)) {
      if (kind === 'none' || (ttl >= 0 && ttl < 120)) continue; // Not there any more, or soon.
      const mine = check([{ string: 'GET', hash: 'HGETALL', list: 'LRANGE' }[kind], key, ...(kind === 'list' ? [0, -1] : [])]);
      const plain = (v) => JSON.stringify(kind === 'hash' ? Object.entries(Object.fromEntries(v.reduce((a, x, i) => (i % 2 ? (a.at(-1).push(x), a) : [...a, [x]]), []))).sort() : v);
      if (plain(mine) !== plain(value)) throw new Error(`${key} did not arrive`);
    }
  } finally {
    check.close();
  }
  return Object.keys(got).length;
}
