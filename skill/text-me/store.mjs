// The database on this PC. It knows the few Redis commands that the server's code uses, so that code runs here unchanged (see home.mjs).
// Everything is answered from memory and written to one SQLite file a moment later. Pictures and files stay in that file only.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SAVE_MS = 1500;
const SOON_MS = 50; // For messages. Whoever sent one was told that it is here.
const LARGE = 60_000; // Longer strings are not kept in memory.
const RELAXED = 60_000; // The live view of a chat changes all the time and can be read again from its transcript.
const isRelaxed = (key) => key.startsWith('cc:l:');
const isBrief = (key) => /^cc:[prt]:/.test(key); // Answers, panels and parts of files on their way. They never reach the disk.

const slice = (list, a, b) => {
  const start = a < 0 ? Math.max(0, list.length + a) : a;
  return list.slice(start, (b < 0 ? list.length + b : b) + 1);
};

function tables(db) {
  db.exec(`PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, kind TEXT NOT NULL, value TEXT NOT NULL, until INTEGER NOT NULL) WITHOUT ROWID;`);
  return {
    all: db.prepare('SELECT key, kind, until, length(value) AS size, CASE WHEN length(value) > ? THEN NULL ELSE value END AS value FROM kv'),
    get: db.prepare('SELECT value FROM kv WHERE key = ?'),
    put: db.prepare('INSERT INTO kv VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, value = excluded.value, until = excluded.until'),
    drop: db.prepare('DELETE FROM kv WHERE key = ?'),
  };
}

/** Opens the database in `file`, or one that only lives in memory. Throws while another process has it open. */
export async function openStore(file) {
  const data = new Map(); // key -> { kind, value, until }. `value` is undefined while it is only in the file.
  const dirty = new Map(); // key -> when it changed first.
  let db = null;
  let sql = null;
  if (file) {
    mkdirSync(dirname(file), { recursive: true });
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(file);
    try {
      sql = tables(db);
      for (const { key, kind, value, until } of sql.all.iterate(LARGE)) {
        const isText = kind === 'string';
        data.set(key, { kind, until, value: value === null && isText ? undefined : decode(kind, value ?? sql.get.get(key).value) });
      }
    } catch (error) {
      db.close();
      throw error;
    }
  }

  let timer = null;
  let savesAt = 0;
  /** Saves in `ms` at the latest. What was planned for later must not hold it up. */
  const plan = (ms) => {
    if (timer && savesAt <= Date.now() + ms) return;
    clearTimeout(timer);
    savesAt = Date.now() + ms;
    timer = setTimeout(() => {
      timer = null;
      try {
        flush();
      } catch (error) {
        console.error(`[connect] database: ${error.message}`);
        plan(SAVE_MS);
      }
    }, ms);
    if (ms >= RELAXED) timer.unref();
  };
  const changed = (key) => {
    if (!db || isBrief(key)) return;
    if (!dirty.has(key)) dirty.set(key, Date.now());
    plan(isRelaxed(key) ? RELAXED : key.startsWith('cc:m:') ? SOON_MS : SAVE_MS);
  };
  function flush(all = false) {
    if (!db || !dirty.size) return;
    const due = [...dirty].filter(([key, at]) => all || !isRelaxed(key) || !data.has(key) || Date.now() - at > RELAXED).map(([key]) => key);
    db.exec('BEGIN');
    try {
      for (const key of due) {
        const entry = data.get(key);
        if (!entry) sql.drop.run(key);
        else if (entry.value !== undefined) sql.put.run(key, entry.kind, encode(entry.kind, entry.value), entry.until);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    for (const key of due) dirty.delete(key);
    if (dirty.size) plan(RELAXED);
  }

  const live = (key) => {
    const entry = data.get(key);
    if (!entry?.until || entry.until > Date.now()) return entry;
    data.delete(key);
    changed(key);
  };
  const of = (key, kind) => {
    const entry = live(key);
    if (entry && entry.kind !== kind) throw new Error(`${key} is a ${entry.kind}`);
    return entry;
  };
  const make = (key, kind, value) => {
    const entry = of(key, kind) ?? { kind, value, until: 0 };
    data.set(key, entry);
    changed(key);
    return entry;
  };
  const text = (key) => {
    const entry = of(key, 'string');
    return entry ? entry.value ?? sql.get.get(key).value : null;
  };

  const run = {
    GET: text,
    SET(key, value, ex, seconds) {
      const entry = { kind: 'string', value, until: ex === 'EX' ? Date.now() + seconds * 1000 : 0 };
      data.set(key, entry);
      if (!db || value.length <= LARGE || isBrief(key)) return changed(key), 'OK';
      sql.put.run(key, 'string', value, entry.until);
      dirty.delete(key);
      entry.value = undefined;
      return 'OK';
    },
    MGET: (...keys) => keys.map(text),
    GETDEL(key) {
      const value = text(key);
      run.DEL(key);
      return value;
    },
    EXISTS: (key) => (live(key) ? 1 : 0),
    TYPE: (key) => live(key)?.kind ?? 'none',
    TTL: (key) => (live(key) ? (live(key).until ? Math.ceil((live(key).until - Date.now()) / 1000) : -1) : -2),
    /** Only patterns like "cc:*". */
    KEYS: (pattern) => [...data.keys()].filter((key) => key.startsWith(pattern.replace(/\*$/, '')) && live(key)),
    DEL: (...keys) => keys.filter((key) => live(key) && (data.delete(key), changed(key), true)).length,
    INCR(key) {
      const value = Number(text(key) ?? 0) + 1;
      make(key, 'string').value = String(value);
      return value;
    },
    EXPIRE(key, seconds) {
      const entry = live(key);
      if (!entry) return 0;
      entry.until = Date.now() + seconds * 1000;
      if (entry.value === undefined) entry.value = sql.get.get(key).value;
      changed(key);
      return 1;
    },
    HSET(key, ...pairs) {
      const { value } = make(key, 'hash', new Map());
      for (let i = 0; i < pairs.length; i += 2) value.set(pairs[i], pairs[i + 1]);
      return pairs.length / 2;
    },
    HSETNX: (key, field, value) => (of(key, 'hash')?.value.has(field) ? 0 : run.HSET(key, field, value)),
    HINCRBY(key, field, by) {
      const value = Number(run.HGET(key, field) ?? 0) + Number(by);
      run.HSET(key, field, String(value));
      return value;
    },
    HGET: (key, field) => of(key, 'hash')?.value.get(field) ?? null,
    HGETALL: (key) => [...(of(key, 'hash')?.value ?? [])].flat(),
    HDEL(key, ...fields) {
      const gone = fields.filter((field) => of(key, 'hash')?.value.delete(field)).length;
      if (gone) changed(key);
      return gone;
    },
    LLEN: (key) => of(key, 'list')?.value.length ?? 0,
    LRANGE: (key, a, b) => slice(of(key, 'list')?.value ?? [], Number(a), Number(b)),
    LTRIM(key, a, b) {
      const entry = of(key, 'list');
      if (entry) (entry.value = slice(entry.value, Number(a), Number(b))), changed(key);
      return 'OK';
    },
    RPUSH: (key, ...values) => make(key, 'list', []).value.push(...values),
  };

  const sweep = () => {
    for (const key of data.keys()) live(key);
  };
  sweep();
  const sweeping = setInterval(sweep, 3_600_000);
  sweeping.unref();

  const execute = ([name, ...args]) => {
    if (!Object.hasOwn(run, name)) throw new Error(`The database does not know ${name}`);
    return run[name](...args);
  };
  return Object.assign(execute, {
    data,
    flush: () => flush(true),
    /** Takes over what `move` of the cloud gave out. */
    take(key, { kind, value, ttl }) {
      if (kind === 'none') return;
      run.DEL(key);
      if (kind === 'string') run.SET(key, value);
      if (kind === 'hash') run.HSET(key, ...value);
      if (kind === 'list') run.RPUSH(key, ...value);
      if (ttl > 0) run.EXPIRE(key, ttl);
    },
    close() {
      clearInterval(sweeping);
      clearTimeout(timer);
      if (!db) return;
      flush(true);
      db.close();
      db = null;
    },
  });
}

const encode = (kind, value) => (kind === 'string' ? value : JSON.stringify(kind === 'hash' ? [...value] : value));
const decode = (kind, value) => (kind === 'string' ? value : kind === 'hash' ? new Map(JSON.parse(value)) : JSON.parse(value));
