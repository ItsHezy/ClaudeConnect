// Local server: runs the real API handlers against an in-memory Redis stand-in.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { generateKeys } from './lib/webpush.js';
import { openStore } from '../skill/text-me/store.mjs';

const VERCEL = JSON.parse(readFileSync(new URL('vercel.json', import.meta.url)));
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.md': 'text/markdown; charset=utf-8', '.svg': 'image/svg+xml' };
const ROUTES = ['messages', 'sync', 'chat', 'ask', 'pc', 'file', 'push', 'status', 'pair/start', 'pair/finish', 'pair/remove', 'together'];

/** The database of the PC without its file, plus the calls that pass through Upstash. */
export async function memoryRedis() {
  const store = await openStore();
  const users = new Map(); // Made with ACL: what each may listen to, by token.
  const ears = new Set();
  const run = {};
  run.PUBLISH = (channel, text) => [...ears].filter((e) => e.channel === channel).map((e) => e.hear(text)).length;
  run.ACL = (what, user, ...rules) => {
    if (what === 'GENTOKEN') return `secret-of-${user}`;
    if (what === 'RESTTOKEN') return `token-of-${user}`;
    if (what === 'DELUSER') {
      for (const e of ears) if (e.token === `token-of-${user}`) e.end();
      return Number(users.delete(`token-of-${user}`));
    }
    users.set(`token-of-${user}`, rules.find((r) => r.startsWith('&')).slice(1));
    return 'OK';
  };
  const execute = ([name, ...args]) => (run[name] ? run[name](...args) : store([name, ...args]));
  execute.listen = (channel, token, hear, end) => {
    if (users.get(token) !== channel) return null;
    const ear = { channel, token, hear, end };
    ears.add(ear);
    return () => ears.delete(ear);
  };
  return execute;
}

export async function startDev({ port = 0, redisPort = 0, env = {} } = {}) {
  const execute = await memoryRedis();
  const body = async (req) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  const listen = (server, p, host) =>
    new Promise((resolve) => server.listen(p, host, () => resolve(server.address().port)));

  const store = createServer(async (req, res) => {
    const channel = /^\/subscribe\/(.+)$/.exec(req.url)?.[1];
    if (channel) {
      const off = execute.listen(channel, req.headers.authorization?.slice(7), (text) => res.write(`data: message,${channel},${text}\n\n`), () => res.end());
      if (!off) return res.writeHead(401).end('{"error":"WRONGPASS"}');
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(`data: subscribe,${channel},1\n\n`);
      return void res.on('close', off);
    }
    const command = JSON.parse(await body(req));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ result: execute(command) }));
  });
  const actualRedisPort = await listen(store, redisPort, '127.0.0.1');
  Object.assign(process.env, env, {
    KV_REST_API_URL: `http://127.0.0.1:${actualRedisPort}`,
    KV_REST_API_TOKEN: 'local',
  });

  const handlers = Object.fromEntries(
    await Promise.all(ROUTES.map(async (name) => [`/api/${name}`, await import(`./api/${name}.js`)])),
  );
  const api = createServer(async (req, res) => {
    // DEV_LAG: as many milliseconds as the way through the internet takes.
    if (process.env.DEV_LAG) await new Promise((done) => setTimeout(done, Number(process.env.DEV_LAG)));
    const url = new URL(req.url, 'http://localhost');
    // What vercel.json does online: the page's own API path, static files and headers.
    const action = /^\/together\/api\/([^/]+)$/.exec(url.pathname)?.[1];
    if (action) {
      url.pathname = '/api/together';
      url.searchParams.set('action', action);
    }
    if (/^\/together(\/|$)/.test(url.pathname) && !url.pathname.includes('..')) {
      const name = /^\/together\/?$/.test(url.pathname) ? '/together/index.html' : url.pathname;
      const file = new URL(`public${name}`, import.meta.url);
      if (!existsSync(file)) return res.writeHead(404).end();
      for (const rule of VERCEL.headers.filter((h) => new RegExp(`^${h.source}$`).test(url.pathname))) {
        for (const h of rule.headers) res.setHeader(h.key, h.value);
      }
      return res.writeHead(200, { 'content-type': TYPES[extname(name)] }).end(readFileSync(file));
    }
    // What the app loads to update itself.
    if (/^\/(version\.json|claude-connect\.apk)$/.test(url.pathname)) {
      const file = new URL(`public${url.pathname}`, import.meta.url);
      return existsSync(file) ? res.writeHead(200).end(readFileSync(file)) : res.writeHead(404).end();
    }
    const handler = handlers[url.pathname]?.[req.method];
    if (!handler) return res.writeHead(handlers[url.pathname] ? 405 : 404).end();
    const payload = await body(req);
    const response = await handler(
      new Request(url, { method: req.method, headers: req.headers, body: payload.length ? payload : undefined }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  const actualPort = await listen(api, port, '127.0.0.1');
  return {
    url: `http://127.0.0.1:${actualPort}`,
    close: () => Promise.all([api, store].map((s) => new Promise((r) => (s.closeAllConnections(), s.close(r))))),
  };
}

if (import.meta.main) {
  const file = new URL('../.local/dev.json', import.meta.url);
  if (!existsSync(file)) {
    mkdirSync(new URL('.', file), { recursive: true });
    const { publicKey, privateKey } = generateKeys();
    writeFileSync(file, JSON.stringify({
      CLAUDE_TOKEN: randomBytes(32).toString('base64url'),
      VAPID_PUBLIC_KEY: publicKey,
      VAPID_PRIVATE_KEY: privateKey,
    }));
  }
  const { url } = await startDev({ port: 8787, redisPort: 8788, env: JSON.parse(readFileSync(file)) });
  console.log(`Claude Connect API on ${url} (in-memory data)`);
}
