// The line between phone and PC. Everything on it is encrypted with a key that only those two have. It runs straight between them where that
// works (same Wi-Fi), and otherwise through the server, which passes on packets it cannot read.
// The app's side is Wire.kt. Both ways carry the same frames, the first byte says which:
//   1 hello    nonce 16 | key 65 | mac 32                 phone: proves that it has the secret
//   2 welcome  nonce 16 | key 65 | session 8 | mac 32     PC: does the same
//   3 data     session 8 | counter 8 | AES-256-GCM        header length 2 | header as JSON | bytes
//              i m p t f: a request   i s t z: its answer   e: news   n t z: the answer to a look at n that the phone has not asked for yet
//   4 gone     session 8                                  PC: does not know this session (any more)
//   5 key, 6 key's answer, as JSON                        makes the secret once, see `enrol`
// The keys of a session come from the secret and a fresh Diffie-Hellman exchange, so an old recording stays closed even if the secret gets out.
import { createCipheriv, createDecipheriv, createECDH, createHash, createHmac, hkdfSync, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:net';
import { deflateRawSync } from 'node:zlib';

const [HELLO, WELCOME, DATA, GONE, KEY, KEY_ANSWER] = [1, 2, 3, 4, 5, 6];
const MOST = 8 * 1024 ** 2; // Bytes in one frame.
const STRANGERS = 20; // Connections that have not proven anything yet.
const PIECE = 500_000; // A longer frame goes through the server in pieces.
const WINDOW = 2000; // Frames may overtake each other on the way through the server, but not by more than this.
const SILENT = 100_000; // The phone says something every 25 s while it is connected.
const FORGOTTEN = 30 * 60_000;
// Each packet through the server takes two commands of the database there, and 500,000 a month are free. So a day has this many packets to spend
// at full speed, saved up for three days at most. Whoever uses more than that gets the news less often, but still gets them.
const DAILY = 5000;
const SLOW = 2000;

const mac = (key, ...parts) => createHmac('sha256', key).update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();
const derive = (from, salt, info) => Buffer.from(hkdfSync('sha256', from, salt, info, 32));
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);
const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const authOf = (secret) => derive(secret, '', 'claude-connect auth');

/** Eight groups of digits that both sides can show, to see that nobody sits in between. */
export const numberOf = (secret) => {
  const hash = createHash('sha256').update('claude-connect number').update(secret).digest();
  return Array.from({ length: 8 }, (_, i) => String(hash.readUInt16BE(i * 2) % 1000).padStart(3, '0')).join(' ');
};

/** The secret both sides end up with. `code` is the part of the pairing code that the server never sees. */
export function secretFrom(shared, phoneKey, pcKey, code) {
  const both = Buffer.concat([phoneKey, pcKey]);
  const salt = code ? pbkdf2Sync(code, both, 300_000, 32, 'sha256') : Buffer.alloc(32);
  return derive(shared, salt, Buffer.concat([Buffer.from('claude-connect secret'), both]));
}
export const proofOf = (secret, phoneKey, pcKey) => mac(authOf(secret), 'key', phoneKey, pcKey);

function ecdh() {
  const pair = createECDH('prime256v1');
  return { key: pair.generateKeys(), with: (other) => pair.computeSecret(other) };
}

/** What the phone will ask next, once it has the answer to `path`, and whether there was anything new in it. As in `fetch` in Repo.kt. */
function following(path, body) {
  const { tag, chats, messages = [], events = [], panel } = JSON.parse(body);
  const now = { tag, after: messages.at(-1)?.id, live: events.at(-1)?.n, panel: panel?.hash };
  const next = path.replace(/([?&])(tag|after|live|panel)=([^&]*)/g, (_, mark, name, old) => `${mark}${name}=${now[name] ?? old}`);
  return { next, isNew: Boolean(chats || messages.length || events.length || panel) };
}

/**
 * `secrets()`: the ones a phone may use, as buffers. `accept(secret)`: a phone has proven that it has this one, called before it hears back.
 * `answer({m, p, t, body})` resolves with {s, t, body}. `enrol(request, straight)` resolves with the answer to frame 5. `straight`: not through the server.
 * `relay(text)`: gives a packet to the server for the phone, resolves with whether anybody was there. `hello()`: what a new session is told first.
 */
export function openWire({ secrets, accept = async () => {}, answer, enrol, relay, hello = () => null, onListen = () => {}, note = () => {}, pause = 600 }) {
  const sessions = new Map(); // By id.
  const strangers = new Set();
  const sockets = new Set();
  let [credit, countedAt] = [DAILY, Date.now()];
  /** How long to collect news before a packet goes through the server. */
  function pace() {
    credit = Math.min(DAILY * 3, credit + ((Date.now() - countedAt) / 86_400_000) * DAILY);
    countedAt = Date.now();
    return credit > 0 ? pause : Math.max(pause, SLOW);
  }
  const spend = () => (credit = Math.max(-DAILY, credit - 1));

  /** Makes a session out of a hello, or returns nothing. Whoever cannot prove anything gets no answer at all. */
  async function meet(frame, send, direct) {
    if (frame.length !== 114) return;
    const [nonce, key, proof] = [frame.subarray(1, 17), frame.subarray(17, 82), frame.subarray(82)];
    const secret = secrets().find((s) => same(proof, mac(authOf(s), 'hello', nonce, key)));
    if (!secret) return;
    const mine = ecdh();
    let shared;
    try {
      shared = mine.with(key);
    } catch {
      return; // Not a point on the curve.
    }
    await accept(secret);
    const [own, id] = [randomBytes(16), randomBytes(8)];
    const [ikm, salt] = [Buffer.concat([secret, shared]), Buffer.concat([nonce, own])];
    const session = {
      id, direct, send, at: Date.now(), used: 0, out: 0n, top: 0n, seen: new Set(), open: derive(ikm, salt, 'p2c'), seal: derive(ikm, salt, 'c2p'), saidAt: 0,
      ring: false, words: null, later: null, next: null,
    };
    sessions.set(id.toString('hex'), session);
    await send(Buffer.concat([[WELCOME], own, mine.key, id, mac(authOf(secret), 'welcome', nonce, key, own, mine.key, id)].map((p) => Buffer.from(p))));
    const first = hello();
    if (first) put(session, { e: JSON.stringify(first) }).catch(() => {});
    return session;
  }

  function put(session, header, body = Buffer.alloc(0)) {
    if (body.length > 1000 && /json|text/.test(header.t ?? '')) {
      const small = deflateRawSync(body);
      if (small.length < body.length * 0.9) [body, header] = [small, { ...header, z: 1 }];
    }
    const head = Buffer.from(JSON.stringify(header));
    const size = Buffer.alloc(2);
    size.writeUInt16BE(head.length);
    const front = Buffer.alloc(17);
    front[0] = DATA;
    session.id.copy(front, 1);
    front.writeBigUInt64BE(++session.out, 9);
    const cipher = createCipheriv('aes-256-gcm', session.seal, Buffer.concat([Buffer.alloc(4), front.subarray(9)]));
    cipher.setAAD(front);
    return session.send(Buffer.concat([front, cipher.update(size), cipher.update(head), cipher.update(body), cipher.final(), cipher.getAuthTag()]));
  }

  /** Opens a data frame. Null when it is not genuine, or was here before. */
  function unpack(session, frame) {
    const front = frame.subarray(0, 17);
    const count = front.readBigUInt64BE(9);
    if (count + BigInt(WINDOW) <= session.top || session.seen.has(count)) return null;
    let plain;
    try {
      const decipher = createDecipheriv('aes-256-gcm', session.open, Buffer.concat([Buffer.alloc(4), front.subarray(9)]));
      decipher.setAAD(front);
      decipher.setAuthTag(frame.subarray(-16));
      plain = Buffer.concat([decipher.update(frame.subarray(17, -16)), decipher.final()]);
      const size = plain.readUInt16BE(0);
      const header = JSON.parse(plain.subarray(2, 2 + size));
      if (count > session.top) session.top = count;
      session.seen.add(count);
      if (session.seen.size > WINDOW * 2) for (const old of session.seen) if (old + BigInt(WINDOW) <= session.top) session.seen.delete(old);
      return { header, body: plain.subarray(2 + size) };
    } catch {
      return null;
    }
  }

  async function take(session, frame) {
    const got = unpack(session, frame);
    if (!got) return;
    session.at = Date.now();
    session.used = process.hrtime.bigint();
    const { i, m, p, t, f, bye } = got.header;
    if (bye) return drop(session);
    if (m === 'PING') return put(session, { i, s: 200 });
    // The phone keeps looking at this, and `f` says that it takes answers to what it has not asked yet.
    const isLook = Boolean(f) && !session.direct && m === 'GET' && /^sync\?tag=(?!.*&(away|echo)\b)/.test(p);
    if (isLook) Object.assign(session, { next: null, saidAt: Date.now() });
    let reply;
    try {
      reply = await answer({ m, p, t, body: got.body });
    } catch (error) {
      note(`Leitung: ${error?.message ?? error}`);
      reply = { s: 500, t: 'application/json', body: Buffer.from('{"error":"Server error"}') };
    }
    if (isLook && reply.s === 200) session.next = following(p, reply.body).next;
    await put(session, { i, s: reply.s, t: reply.t }, reply.body);
  }

  /** The answer to what the phone will ask when it hears that there is news. That saves it the way there and back. Null if there is nothing in it. */
  async function ahead(session) {
    const path = session.next;
    if (!path) return null;
    // Not the phone itself is looking here.
    const { s, t, body } = await answer({ m: 'GET', p: `${path}&away`, body: Buffer.alloc(0) });
    if (s !== 200 || session.next !== path) return null;
    const { next, isNew } = following(path, body);
    if (!isNew) return null;
    session.next = next;
    return { head: { n: path, t }, body };
  }

  function drop(session) {
    sessions.delete(session.id.toString('hex'));
    clearTimeout(session.later);
    session.end?.();
  }

  // ---- Straight between the two

  const server = createServer((socket) => {
    if (strangers.size >= STRANGERS) return void socket.destroy();
    strangers.add(socket);
    sockets.add(socket);
    socket.setNoDelay(true);
    let session = null;
    let meeting = false;
    let rest = [];
    let have = 0;
    const late = setTimeout(() => socket.destroy(), 8000);
    const send = (frame) => new Promise((done) => {
      if (socket.destroyed) return done(false);
      const size = Buffer.alloc(4);
      size.writeUInt32BE(frame.length);
      socket.cork();
      socket.write(size);
      socket.write(frame, (error) => done(!error));
      socket.uncork();
    });
    const take1 = async (frame) => {
      if (session) return frame[0] === DATA ? take(session, frame) : undefined;
      if (meeting || (frame[0] !== HELLO && frame[0] !== KEY)) return void socket.destroy();
      meeting = true;
      if (frame[0] === KEY) {
        // The phone comes back with a hello once it has the secret.
        const reply = await enrol(JSON.parse(frame.subarray(1)), true).catch(() => null);
        if (reply) await send(Buffer.concat([Buffer.from([KEY_ANSWER]), Buffer.from(JSON.stringify(reply))]));
        return void socket.end();
      }
      session = await meet(frame, send, true);
      if (!session) return void socket.destroy();
      clearTimeout(late);
      strangers.delete(socket);
      session.end = () => socket.destroy();
      if (socket.destroyed) drop(session);
    };
    socket.on('data', (data) => {
      rest.push(data);
      have += data.length;
      while (have >= 4) {
        if (rest[0].length < 4) rest = [Buffer.concat(rest)];
        const size = rest[0].readUInt32BE(0);
        if (!size || size > (session ? MOST : 1000)) return void socket.destroy();
        if (have < 4 + size) return;
        const all = rest.length > 1 ? Buffer.concat(rest) : rest[0];
        rest = [all.subarray(4 + size)];
        have -= 4 + size;
        take1(Buffer.from(all.subarray(4, 4 + size))).catch((error) => {
          if (session) note(`Leitung: ${error?.message ?? error}`);
          else socket.destroy();
        });
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      clearTimeout(late);
      strangers.delete(socket);
      sockets.delete(socket);
      if (session) drop(session);
    });
  });
  let closed = false;
  let wanted = 0;
  const listen = () => closed || server.listening || server.listen(wanted, '0.0.0.0');
  server.on('listening', () => onListen(server.address().port));
  server.on('error', (error) => {
    note(`Anschluss ${wanted}: ${error.code ?? error.message}`);
    // The keeper from before an update may still have it.
    if (error.code === 'EADDRINUSE') setTimeout(listen, 2000).unref();
  });

  // ---- Through the server

  const pieces = new Map(); // Frames that arrive in parts, by id.
  async function relayed(frame) {
    const post = (...parts) => (spend(), relay(b64(Buffer.concat(parts))));
    if (frame.length <= PIECE) return post(Buffer.from([0]), frame);
    const id = randomBytes(4);
    const count = Math.ceil(frame.length / PIECE);
    for (let i = 0; i < count; i++) {
      if (!(await post(Buffer.from([1]), id, Buffer.from([i, count]), frame.subarray(i * PIECE, (i + 1) * PIECE)))) return false;
    }
    return true;
  }
  /** A packet from the phone that came through the server. */
  async function heard(text) {
    let packet = Buffer.from(String(text), 'base64url');
    spend();
    if (packet[0] === 1) {
      const id = packet.toString('hex', 1, 5);
      const [index, count] = [packet[5], packet[6]];
      const mine = pieces.get(id) ?? { at: Date.now(), parts: [] };
      if (!count || index >= count || count > 20) return;
      pieces.set(id, mine);
      mine.parts[index] = packet.subarray(7);
      if (mine.parts.filter(Boolean).length < count) return;
      pieces.delete(id);
      packet = Buffer.concat([Buffer.from([0]), ...mine.parts]);
    }
    if (packet[0] !== 0) return;
    const frame = packet.subarray(1);
    if (frame[0] === HELLO) return void (await meet(frame, relayed, false));
    if (frame[0] === KEY) {
      const reply = await enrol(JSON.parse(frame.subarray(1)), false);
      return void (await relayed(Buffer.concat([Buffer.from([KEY_ANSWER]), Buffer.from(JSON.stringify(reply))])));
    }
    if (frame[0] !== DATA || frame.length < 35) return;
    const session = sessions.get(frame.toString('hex', 1, 9));
    if (!session || session.direct) return void (await relayed(Buffer.concat([Buffer.from([GONE]), frame.subarray(1, 9)])));
    await take(session, frame);
  }

  // ---- News for the phone

  /** The session the phone used last. It tries several ways at once and stays with the fastest. */
  const best = () => [...sessions.values()].reduce((a, s) => (s.used > (a?.used ?? 0) ? s : a), null);
  /** Through the server every word counts, so news are bundled there. */
  async function say(data) {
    const session = best();
    if (!session) return false;
    if (session.direct) return put(session, { e: data });
    if (data === 'echo') return put(session, { e: data });
    if (data.startsWith('{"view"')) return put(session, { e: data });
    const isWords = data.startsWith('{');
    if (isWords) session.words = data;
    else session.ring = true;
    if (session.later) return true;
    const wait = Math.max(0, session.saidAt + pace() - Date.now());
    session.later = setTimeout(async () => {
      const { ring, words } = session;
      Object.assign(session, { ring: false, words: null, saidAt: Date.now() });
      let there = true;
      const news = ring ? await ahead(session).catch(() => null) : null;
      if (news) there = await put(session, { ...news.head, ...(words && { e: words }) }, news.body).catch(() => true);
      else {
        if (ring) there = await put(session, { e: '1' }).catch(() => true);
        if (there && words) await put(session, { e: words }).catch(() => {});
      }
      session.later = null;
      if (!there) drop(session);
      else if (session.ring || session.words) say(session.words ?? '1');
    }, wait);
    return true;
  }

  const tidy = setInterval(() => {
    for (const s of sessions.values()) if (Date.now() - s.at > (s.direct ? SILENT : FORGOTTEN)) drop(s);
    for (const [id, p] of pieces) if (Date.now() - p.at > 60_000) pieces.delete(id);
  }, 30_000);
  tidy.unref();

  return {
    heard, say,
    /** Opens the way straight to this PC. */
    listen: (port) => ((wanted = port), listen()),
    port: () => server.address()?.port ?? 0,
    /** 'direct', 'relay' or '' */
    way: () => (best() ? (best().direct ? 'direct' : 'relay') : ''),
    /** The phone is not paired any more, or another one is. */
    hangUp: () => [...sessions.values()].forEach(drop),
    async close() {
      closed = true;
      clearInterval(tidy);
      [...sessions.values()].forEach(drop);
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise((done) => server.close(done));
    },
  };
}

/** The phone's side, for tests and to see whether the way in is open. */
export { b64, authOf, derive, mac, ecdh, HELLO, WELCOME, DATA, GONE, KEY, KEY_ANSWER };
