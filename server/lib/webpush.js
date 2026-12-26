// Web Push without a library: encrypts for the phone (RFC 8291, aes128gcm) and signs in with our key (RFC 8292).
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';

const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const from64 = (text) => Buffer.from(text, 'base64url');

export function generateKeys() {
  const pair = createECDH('prime256v1');
  pair.generateKeys();
  // The private one can be shorter than 32 bytes when it starts with zeros.
  return { publicKey: b64(pair.getPublicKey()), privateKey: b64(Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()]).subarray(-32)) };
}

export function encrypt(payload, { p256dh, auth }, salt = randomBytes(16)) {
  const phone = from64(p256dh);
  const mine = createECDH('prime256v1');
  const own = mine.generateKeys();
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), phone, own]);
  const ikm = Buffer.from(hkdfSync('sha256', mine.computeSecret(phone), from64(auth), info, 32));
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(payload), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([own.length]), own, body]);
}

export function signIn(endpoint, { subject, publicKey, privateKey }, now = Date.now()) {
  const point = from64(publicKey);
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: privateKey, x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) } });
  const said = `${b64('{"typ":"JWT","alg":"ES256"}')}.${b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }))}`;
  return `vapid t=${said}.${b64(sign('sha256', Buffer.from(said), { key, dsaEncoding: 'ieee-p1363' }))}, k=${publicKey}`;
}

/** Throws with `statusCode` when the push service says no. */
export async function sendNotification({ endpoint, keys }, payload, { TTL, urgency, timeout = 8000, vapidDetails }) {
  const res = await fetch(endpoint, {
    method: 'POST', body: encrypt(payload, keys), signal: AbortSignal.timeout(timeout),
    headers: { ttl: String(TTL), urgency, authorization: signIn(endpoint, vapidDetails), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream' },
  });
  if (!res.ok) throw Object.assign(new Error(`push service answered ${res.status}`), { statusCode: res.status });
}
