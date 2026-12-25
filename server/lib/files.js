import { HttpError } from './http.js';
import { redis } from './redis.js';

// Pictures and files live in Redis as base64 and disappear after 30 days. The app keeps its own copy.
// The size keeps a request below Vercel's 4.5 MB limit, also in base64 on the way to Redis.
export const MAX_BYTES = 3_000_000;
const KEEP_SECONDS = 30 * 24 * 3600;
const key = (id) => `cc:f:${id}`;
// A larger file stays on the PC. When the phone wants it, it comes in parts of the same size, and each is gone once it was fetched.
const PART_SECONDS = 15 * 60;
const partKey = (id) => `cc:p:${id}`;

/** Chosen by the sender, so a repeated upload replaces itself. */
export function fileId(value) {
  if (typeof value !== 'string' || !/^[\w-]{16,64}$/.test(value)) throw new HttpError(400, 'file id is invalid');
  return value;
}

export async function saveFile(id, bytes, once = false) {
  if (!bytes.length) throw new HttpError(400, 'The file is empty');
  if (bytes.length > MAX_BYTES) throw new HttpError(413, 'The file is larger than 3 MB');
  await redis('SET', (once ? partKey : key)(id), bytes.toString('base64'), 'EX', once ? PART_SECONDS : KEEP_SECONDS);
}

export async function loadFile(id, once = false) {
  const stored = once ? await redis('GETDEL', partKey(id)) : await redis('GET', key(id));
  if (!stored) throw new HttpError(404, 'This file is no longer on the server');
  return Buffer.from(stored, 'base64');
}

/** Checks what a message says about its file. Returns undefined when it has none. Only the PC may send one that it keeps. */
export async function fileInfo(file, from) {
  if (file === undefined || file === null) return undefined;
  const id = fileId(file.id);
  const { name, type, size, w, h, path, at } = file;
  if (typeof name !== 'string' || !name.trim() || name.length > 120) throw new HttpError(400, 'file name is invalid');
  if (typeof type !== 'string' || !/^[\w.+-]{1,60}\/[\w.+-]{1,80}$/.test(type)) throw new HttpError(400, 'file type is invalid');
  const whole = (n) => Number.isSafeInteger(n) && n > 0;
  if (!whole(size)) throw new HttpError(400, 'file size is invalid');
  if (path !== undefined) {
    if (from !== 'claude' || typeof path !== 'string' || !path || path.length > 400 || !whole(at)) throw new HttpError(400, 'file path is invalid');
    return { id, name, type, size, path, at };
  }
  if (!Number(await redis('EXISTS', key(id)))) throw new HttpError(409, 'Upload the file first');
  return { id, name, type, size, ...(whole(w) && whole(h) && { w, h }) };
}

/** Stands in for the text where only text fits. */
export const fileLabel = (file) => (file.type.startsWith('image/') ? '📷 Picture' : `📎 ${file.name}`);
