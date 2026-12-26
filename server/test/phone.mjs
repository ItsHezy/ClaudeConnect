// The phone's side of the line in skill/text-me/wire.mjs, as Wire.kt does it. Only for tests.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import { inflateRawSync } from 'node:zlib';
import { authOf, DATA, derive, ecdh, GONE, HELLO, KEY, KEY_ANSWER, mac, proofOf, secretFrom, WELCOME } from '../../skill/text-me/wire.mjs';

const nonceOf = (count) => {
  const n = Buffer.alloc(12);
  n.writeBigUInt64BE(count, 4);
  return n;
};
const timeout = (ms, what) => new Promise((_, no) => setTimeout(() => no(new Error(`${what} took too long`)), ms).unref());

/** One session on top of `send(frame)`. Feed what arrives into `take`. */
export class Session {
  events = [];
  ahead = []; // Answers to looks that have not been asked for.
  out = 0n;
  waits = new Map();
  next = 1;
  gone = false;
  constructor(secret, send) {
    Object.assign(this, { secret, send });
  }
  async hello() {
    this.nonce = randomBytes(16);
    this.mine = ecdh();
    const met = new Promise((done) => (this.met = done));
    await this.send(Buffer.concat([Buffer.from([HELLO]), this.nonce, this.mine.key, mac(authOf(this.secret), 'hello', this.nonce, this.mine.key)]));
    return met;
  }
  take(frame) {
    if (frame[0] === WELCOME && !this.id) {
      const [nonce, key, id, proof] = [frame.subarray(1, 17), frame.subarray(17, 82), frame.subarray(82, 90), frame.subarray(90)];
      if (!proof.equals(mac(authOf(this.secret), 'welcome', this.nonce, this.mine.key, nonce, key, id))) return;
      const [ikm, salt] = [Buffer.concat([this.secret, this.mine.with(key)]), Buffer.concat([this.nonce, nonce])];
      Object.assign(this, { id: Buffer.from(id), seal: derive(ikm, salt, 'p2c'), open: derive(ikm, salt, 'c2p') });
      return this.met(true);
    }
    if (frame[0] === GONE && this.id?.equals(frame.subarray(1, 9))) return void (this.gone = true);
    if (frame[0] !== DATA || !this.id?.equals(frame.subarray(1, 9))) return;
    const decipher = createDecipheriv('aes-256-gcm', this.open, nonceOf(frame.readBigUInt64BE(9)));
    decipher.setAAD(frame.subarray(0, 17));
    decipher.setAuthTag(frame.subarray(-16));
    const plain = Buffer.concat([decipher.update(frame.subarray(17, -16)), decipher.final()]);
    const size = plain.readUInt16BE(0);
    const header = JSON.parse(plain.subarray(2, 2 + size));
    const body = header.z ? inflateRawSync(plain.subarray(2 + size)) : plain.subarray(2 + size);
    if (header.n !== undefined) this.ahead.push({ path: header.n, body: JSON.parse(body) });
    if (header.e !== undefined) this.events.push(header.e);
    this.waits.get(header.i)?.({ status: header.s, type: header.t, body });
  }
  frame(header, body = Buffer.alloc(0)) {
    const front = Buffer.concat([Buffer.from([DATA]), this.id, Buffer.alloc(8)]);
    front.writeBigUInt64BE(++this.out, 9);
    const head = Buffer.from(JSON.stringify(header));
    const cipher = createCipheriv('aes-256-gcm', this.seal, nonceOf(this.out));
    cipher.setAAD(front);
    return Buffer.concat([front, cipher.update(Buffer.concat([Buffer.from([head.length >> 8, head.length & 255]), head, body])), cipher.final(), cipher.getAuthTag()]);
  }
  async call(m, p, body, t = 'application/json') {
    const i = this.next++;
    const answer = new Promise((done) => this.waits.set(i, done));
    await this.send(this.frame({ i, m, p, t, ...(this.wantsAhead && { f: 1 }) }, body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))));
    const { status, type, body: bytes } = await Promise.race([answer, timeout(8000, `${m} ${p}`)]);
    return { status, body: /json/.test(type ?? '') ? JSON.parse(bytes) : bytes };
  }
  async event(want = () => true) {
    for (let i = 0; i < 400; i++) {
      const at = this.events.findIndex(want);
      if (at >= 0) return this.events.splice(at, 1)[0];
      await new Promise((r) => setTimeout(r, 10));
    }
    return null;
  }
}

/** Straight to the PC. Resolves with null when it hangs up on the hello. */
export async function direct(secret, port) {
  const socket = connect(port, '127.0.0.1');
  const session = new Session(secret, (frame) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(frame.length);
    socket.write(Buffer.concat([size, frame]));
  });
  session.socket = socket;
  let rest = Buffer.alloc(0);
  socket.on('data', (d) => {
    rest = Buffer.concat([rest, d]);
    while (rest.length >= 4 && rest.length >= 4 + rest.readUInt32BE(0)) {
      const end = 4 + rest.readUInt32BE(0);
      session.take(rest.subarray(4, end));
      rest = rest.subarray(end);
    }
  });
  const closed = new Promise((done) => socket.on('close', () => ((session.gone = true), done(false))).on('error', () => {}));
  return (await Promise.race([session.hello(), closed])) ? session : null;
}

/** Through the server. `call(method, path, body)` asks it as the phone does. */
export async function mailbox(call) {
  const { url, token } = (await call('GET', 'sync?bell')).body.bell;
  const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' } });
  const box = { hear: () => {}, packets: [] };
  const pieces = new Map();
  (async () => {
    let rest = '';
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines.filter((l) => l.startsWith('data: message,'))) {
        const text = line.split(',').slice(2).join(',');
        if (!text.startsWith('{"wire"')) continue;
        box.packets.push(text);
        const packet = Buffer.from(JSON.parse(text).wire, 'base64url');
        if (packet[0] === 0) box.hear(packet.subarray(1));
        else {
          const id = packet.toString('hex', 1, 5);
          const mine = pieces.get(id) ?? [];
          pieces.set(id, mine);
          mine[packet[5]] = packet.subarray(7);
          if (mine.filter(Boolean).length === packet[6]) box.hear(Buffer.concat(mine));
        }
      }
    }
  })().catch(() => {});
  box.send = async (frame) => (await call('POST', 'sync', { wire: Buffer.concat([Buffer.from([0]), frame]).toString('base64url') })).body.ok;
  return box;
}

export async function through(secret, box) {
  const session = new Session(secret, box.send);
  box.hear = (frame) => session.take(frame);
  await Promise.race([session.hello(), timeout(6000, 'hello')]);
  return session;
}

const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** What a code from `directCode` says: where the PC is, and the secret. Null when there is a slip in it. */
export function readCode(code) {
  const number = [...code.slice(0, 7)].reduce((sum, l) => sum * LETTERS.length + LETTERS.indexOf(l), 0);
  const parts = [24, 16, 8, 0].map((shift) => Math.floor(number / 2 ** shift) % 256);
  const secret = code.slice(7);
  const check = [...parts, ...[...secret].map((l) => LETTERS.indexOf(l))].reduce((sum, n, i) => (sum * 7 + n + i) % 65_521, 0) % 6;
  return Math.floor(number / 2 ** 32) === check ? { address: parts.join('.'), secret } : null;
}

/** A way straight to the PC that only makes the secret, in the shape of a mailbox. */
export function doorstep(port) {
  const box = { hear: () => {}, closed: false };
  const socket = connect(port, '127.0.0.1');
  let rest = Buffer.alloc(0);
  socket.on('data', (d) => {
    rest = Buffer.concat([rest, d]);
    if (rest.length >= 4 && rest.length >= 4 + rest.readUInt32BE(0)) box.hear(rest.subarray(4, 4 + rest.readUInt32BE(0)));
  });
  box.end = new Promise((done) => socket.on('close', () => done((box.closed = true))).on('error', () => {}));
  box.send = async (frame) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(frame.length);
    socket.write(Buffer.concat([size, frame]));
  };
  return box;
}

/** Makes the secret together with the PC. `kind`: 2 for a code that works without a server. Null when the PC does not want to, false when the code was wrong. */
export async function join(box, device, code = '', kind = 1) {
  const mine = ecdh();
  const answer = new Promise((done) => (box.hear = (frame) => frame[0] === KEY_ANSWER && done(JSON.parse(frame.subarray(1)))));
  await box.send(Buffer.concat([Buffer.from([KEY]), Buffer.from(JSON.stringify({ k: mine.key.toString('base64url'), d: device, ...(code && { c: kind }) }))]));
  const { k, m, e } = await Promise.race([answer, timeout(6000, 'key')]);
  if (e) return null;
  const theirs = Buffer.from(k, 'base64url');
  const secret = secretFrom(mine.with(theirs), mine.key, theirs, code);
  return proofOf(secret, mine.key, theirs).equals(Buffer.from(m, 'base64url')) ? secret : false;
}
