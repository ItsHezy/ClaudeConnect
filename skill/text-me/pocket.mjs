// What the phone can change on this PC: open new chats, pick folders, set model, effort and permission mode, see usage and context.
// Orders come through the server (server/lib/orders.js) and are only accepted there from the paired phone. Only a side question costs tokens.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { clean, clip } from './live.mjs';
import { agentSteps, taskOutput } from './panel.mjs';
import { filesOf, givePart, newestIn, offer } from './pcfiles.mjs';
import { chatWith, desktopChats, ownChat, Problem, saveOwnChat, savePrefs, setChat, wanted } from './lib.mjs';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
const MODEL = /^[\w.\-[\]]{1,60}$/;
const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};
const settings = () => readJson(join(CLAUDE_HOME, 'settings.json')) ?? {};
export const mayBypass = () => settings().permissions?.disableBypassPermissionsMode !== 'disable';

/** Without what belongs to the session that started this process. */
export const cleanEnv = () => Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => !/^(CLAUDE|ANTHROPIC)/i.test(k) || /^CLAUDE_CONNECT_(?!TEST)|^CLAUDE_CONFIG_DIR$/.test(k)));

// ---- Asking Claude Code without a prompt

/** Starts Claude Code, asks what `questions` wants and ends it. Nothing is saved, and only a side question is sent to a model. */
async function ask(program, args, cwd, questions, patience = 40_000) {
  // These questions are the user's own, so they may reach Anthropic even if background traffic is switched off. The rest stays off.
  const env = {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1', DISABLE_FEEDBACK_COMMAND: '1',
  };
  const child = spawn(program, [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config',
    '--settings', JSON.stringify({ env, disableAllHooks: true }), ...args,
  ], { cwd, env: cleanEnv(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const waiting = new Map();
  const over = new Promise((_, no) => {
    child.on('error', () => no(new Problem('Claude Code lässt sich auf dem PC nicht starten.')));
    child.on('close', () => no(new Problem('Claude Code hat auf dem PC nicht geantwortet.')));
    setTimeout(() => no(new Problem('Claude Code hat auf dem PC zu lange gebraucht.')), patience).unref();
  });
  over.catch(() => {});
  child.stdin.on('error', () => {});
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      const m = JSON.parse(line);
      if (m.type === 'control_response') waiting.get(m.response.request_id)?.(m.response);
    } catch {}
  });
  const request = async (subtype, more) => {
    const id = randomUUID();
    const answer = new Promise((ok) => waiting.set(id, ok));
    child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: id, request: { subtype, ...more } })}\n`);
    const { subtype: how, response, error } = await Promise.race([answer, over]);
    if (how !== 'success') throw new Problem(subtype === ASIDE ? refused(error) : 'Das kann diese Version von Claude Code nicht.');
    return response ?? {};
  };
  try {
    return await questions(request, await request('initialize'));
  } finally {
    child.stdin.end();
    setTimeout(() => child.kill(), 3000).unref();
  }
}

// ---- Side questions

const ASIDE = 'side_question';
const PATIENCE = 150_000; // A long chat and much thinking take a while.
const refused = (error) => (/unsupported|unknown|subtype/i.test(error ?? '') ? 'Das kann diese Version von Claude Code nicht.' : `Das hat nicht geklappt: ${clip(clean(String(error ?? '')), 300)}`);

/** What the phone sends along: the question, and what was asked and answered in the side chat before. */
function asideFrom({ text, history }) {
  const question = clip(clean(String(text ?? '')), 4000).trim();
  if (!question) throw new Problem('Da steht noch keine Frage.');
  const before = (Array.isArray(history) ? history : []).filter((h) => typeof h?.question === 'string' && typeof h?.response === 'string');
  return { question, history: before.slice(-10).map((h) => ({ question: h.question.slice(0, 4000), response: h.response.slice(0, 4000) })) };
}

/**
 * Claude Code's own /btw: answered with everything that is in the chat, but without tools. It neither disturbs nor changes the chat. One that is
 * open here answers itself, which is quicker and cheaper. Otherwise a second process reads the transcript and leaves it as it is.
 */
async function aside(order, keeper) {
  const s = chatWith(order.chat);
  const found = s && keeper.transcript(order.chat);
  if (!found) throw new Problem('In diesem Chat steht noch nichts, wonach du fragen kannst.');
  const what = asideFrom(order);
  const { response } = (await keeper.aside(order.chat, { subtype: ASIDE, ...what }, PATIENCE)) ?? (await ask(
    keeper.program(), ['--resume', s.cliSessionId, ...(s.model ? ['--model', s.model] : []), ...(s.effort ? ['--effort', s.effort] : [])], found.cwd,
    (request) => request(ASIDE, what), PATIENCE,
  ));
  const text = clip(clean(String(response ?? '')), 30_000).trim();
  if (!text) throw new Problem('Claude hat darauf nichts geantwortet. Versuch es nochmal.');
  return { text };
}

const kept = new Map();
/** Remembers an answer for a while. Two that ask at once share it. */
function keep(name, ms, make) {
  const old = kept.get(name);
  if (old && Date.now() - old.at < ms) return old.value;
  const value = make();
  kept.set(name, { at: Date.now(), value });
  value.catch(() => kept.delete(name));
  return value;
}

/** Models with their efforts and the size of their context window. */
export const models = (program) => keep('models', 6 * 3_600_000, () => ask(program, [], homedir(), async (request, init) => {
  const found = new Map();
  for (const m of init.models ?? []) {
    const id = m.resolvedModel || m.value;
    if (found.has(id)) continue;
    await request('set_model', { model: id });
    const { maxTokens } = await request('get_context_usage', { detail: 'summary' });
    const [name, ...about] = String(m.description ?? '').split(' · ');
    found.set(id, { id, name: about.length ? name : m.displayName, text: about.join(' · '), efforts: m.supportsEffort ? m.supportedEffortLevels ?? [] : [], window: Number(maxTokens) || 0 });
  }
  return [...found.values()];
}));

/** The size of the context window of other models, 0 for those this version no longer knows. */
export async function windowsOf(program, ids) {
  const sizes = new Map((await models(program)).map((m) => [m.id, m.window]));
  const more = ids.filter((m) => !sizes.has(m) && MODEL.test(m)).slice(0, 8);
  if (more.length) {
    await ask(program, [], homedir(), async (request) => {
      for (const model of more) {
        sizes.set(model, await request('set_model', { model }).then(() => request('get_context_usage', { detail: 'summary' })).then((r) => Number(r.maxTokens) || 0, () => 0));
      }
    });
  }
  return sizes;
}

/** How much of the plan is used up. */
const usage = (program) => keep('usage', 45_000, () => ask(program, [], homedir(), async (request) => {
  // Otherwise it also goes through every chat on this PC, which can take minutes.
  const { rate_limits: r, subscription_type: plan } = await request('get_usage', { skip_behaviors: true });
  const limits = (r?.limits ?? []).map((l) => ({
    kind: l.kind, model: l.scope?.model?.display_name ?? '', percent: Math.round(l.percent ?? 0), resetsAt: Date.parse(l.resets_at) || 0,
  }));
  return { plan: String(plan ?? ''), limits, at: Date.now() };
}));

const parts = (r) => ({
  used: r.totalTokens, max: r.maxTokens,
  parts: (r.categories ?? []).filter((c) => c.kind === 'used' && c.tokens > 0).map((c) => ({ id: c.id ?? '', name: c.name, tokens: c.tokens })),
});

// ---- Folders

const real = (path) => {
  if (typeof path !== 'string' || path.length > 400 || !isAbsolute(path)) throw new Problem('Das ist kein gültiger Ordner.');
  // Network folders would send this PC's sign-in to whatever computer the path names.
  if (/^[\\/]{2}/.test(path)) throw new Problem('Netzwerkordner gehen vom Handy aus nicht.');
  const full = resolve(path);
  if (!existsSync(full) || !statSync(full).isDirectory()) throw new Problem('Diesen Ordner gibt es auf dem PC nicht.');
  return full;
};
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Folders the user has said yes to in Claude Code, and everything in them. */
export function isTrusted(folder) {
  const home = process.env.CLAUDE_CONFIG_DIR ? join(CLAUDE_HOME, '.claude.json') : join(homedir(), '.claude.json');
  const yes = Object.entries(readJson(home)?.projects ?? {}).filter(([, p]) => p?.hasTrustDialogAccepted).map(([path]) => resolve(path));
  const known = [...yes, ...desktopChats().filter((c) => c.cwd).map((c) => resolve(c.cwd))];
  for (let at = resolve(folder); ; at = dirname(at)) {
    // Saying yes to a whole drive or the home folder does not cover what else lies in there.
    if ((same(at, resolve(folder)) || (!same(at, homedir()) && at !== parse(at).root)) && known.some((k) => same(k, at))) return true;
    if (at === dirname(at)) return false;
  }
}

const place = (path) => ({ path, name: basename(path) || path, trusted: isTrusted(path) });

function recents() {
  const newest = new Map();
  for (const c of desktopChats()) if (c.cwd && existsSync(c.cwd)) newest.set(c.cwd, Math.max(newest.get(c.cwd) ?? 0, c.lastActivityAt ?? 0));
  return [...newest].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([path]) => place(path));
}

const drives = () => (process.platform === 'win32' ? [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((d) => `${d}:\\`).filter((d) => existsSync(d)) : ['/']);

const homeOf = (chat) => {
  const s = chatWith(chat);
  return [s?.cwd, s?.originCwd].filter((f) => f && existsSync(f));
};

/** A folder with its files. Without a path it starts where the chat works, with the newest files below that. */
async function browse(chat, path) {
  const at = path ? real(path) : homeOf(chat)[0];
  if (!at) throw new Problem('Den Ordner von diesem Chat gibt es auf dem PC nicht mehr.');
  const { trusted, ...list } = folders(at);
  const files = filesOf(at);
  return { ...list, files: files.slice(0, 300), moreFiles: Math.max(0, files.length - 300), newest: path ? [] : await newestIn(at) };
}

function folders(path) {
  const at = real(path);
  let names;
  try {
    names = readdirSync(at, { withFileTypes: true });
  } catch {
    throw new Problem('Diesen Ordner darf Claude Connect nicht öffnen.');
  }
  names = names.filter((d) => d.isDirectory() && !/^[.$]|^(node_modules|System Volume Information|Recovery|Config\.Msi)$/i.test(d.name)).map((d) => d.name);
  names.sort((a, b) => a.localeCompare(b, 'de', { numeric: true, sensitivity: 'base' }));
  return { ...place(at), parent: dirname(at) === at ? '' : dirname(at), folders: names.slice(0, 500), more: Math.max(0, names.length - 500) };
}

function makeFolder(parent, name) {
  const n = String(name ?? '').trim();
  if (!/^[^<>:"/\\|?*\u0000-\u001f]{1,80}$/.test(n) || /^\.+$|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) throw new Problem('Dieser Name geht für einen Ordner nicht.');
  const path = join(real(parent), n);
  if (existsSync(path)) {
    // An empty one is as good as new, for example when the answer got lost and they tapped again.
    if (statSync(path).isDirectory() && !readdirSync(path).length) return { ...place(path), trusted: true };
    throw new Problem('Einen Ordner mit diesem Namen gibt es dort schon.');
  }
  try {
    mkdirSync(path);
  } catch {
    throw new Problem('In diesem Ordner darf Claude Connect nichts anlegen.');
  }
  return { ...place(path), trusted: true }; // Empty, so nothing in it can do harm.
}

// ---- Settings

function checked({ model, effort, mode }) {
  const set = {};
  if (model !== undefined) {
    if (!MODEL.test(model)) throw new Problem('Dieses Modell kenne ich nicht.');
    set.model = model;
  }
  if (effort !== undefined) {
    if (!EFFORTS.includes(effort)) throw new Problem('Diese Aufwandsstufe kenne ich nicht.');
    set.effort = effort;
  }
  if (mode !== undefined) {
    if (!MODES.includes(mode)) throw new Problem('Diesen Modus kenne ich nicht.');
    if (mode === 'bypassPermissions' && !mayBypass()) throw new Problem('„Berechtigungen umgehen“ ist auf dem PC gesperrt.');
    set.permissionMode = mode;
  }
  return set;
}

const titleFrom = (text) => clip(clean(String(text ?? '')), 400).replace(/\s+/g, ' ').trim().replace(/^(.{48}\S*)\s[\s\S]*$/, '$1…').slice(0, 80) || 'Neuer Chat';

/**
 * Does one order and returns the answer for the phone. `keeper` is what only the keeper can do with chats:
 * {program, controls(chat), apply(chat, set), stop(chat, task), aside(chat, request, patience), transcript(chat), search(words), health()}.
 */
export async function carryOut(order, keeper) {
  const { chat } = order;
  switch (order.kind) {
    case 'about': {
      const s = settings();
      const last = desktopChats().sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))[0];
      return {
        models: await models(keeper.program()), modes: MODES.filter((m) => m !== 'bypassPermissions' || mayBypass()),
        model: String(last?.model ?? ''), effort: String(last?.effort ?? s.effortLevel ?? 'high'),
        mode: MODES.includes(s.permissions?.defaultMode) ? s.permissions.defaultMode : 'default',
        recents: recents(), drives: drives(), home: homedir(),
      };
    }
    case 'usage': return usage(keeper.program());
    case 'folders': return folders(order.path);
    case 'files': return browse(chat, order.path);
    case 'file': return offer(order.path, homeOf(chat));
    case 'part': return givePart(order);
    case 'mkdir': return makeFolder(order.path, order.name);
    case 'new': {
      if (!/^pocket_[\w-]{36}$/.test(chat ?? '') || ownChat(chat)) throw new Problem('Dieser Chat ist schon offen.');
      const cwd = real(order.folder);
      if (!order.trust && !isTrusted(cwd)) throw new Problem('Diesem Ordner hast du noch nicht vertraut.');
      const set = checked(order);
      const now = Date.now();
      saveOwnChat({
        sessionId: chat, cliSessionId: randomUUID(), cwd, title: titleFrom(order.title), createdAt: now, lastActivityAt: now, unnamed: true,
        permissionMode: 'default', trusted: true, ...set,
      });
      return { chat };
    }
    case 'set': {
      if (!chatWith(chat)) throw new Problem('Diesen Chat gibt es auf dem PC nicht mehr.');
      const set = checked(order);
      if (!keeper.controls(chat)) throw new Problem('Bei diesem Chat geht das nur am PC.');
      await keeper.apply(chat, set);
      setChat(chat, set);
      return {};
    }
    case 'stop': return (await keeper.stop(chat, order.task)) ?? {};
    case 'rename': case 'archive': {
      const own = ownChat(chat);
      if (!own) throw new Problem('Das geht nur bei Chats, die du am Handy geöffnet hast.');
      if (order.kind === 'archive') saveOwnChat({ ...own, isArchived: true });
      else {
        saveOwnChat({ ...own, unnamed: undefined });
        setChat(chat, { title: titleFrom(order.title) });
      }
      return {};
    }
    case 'context': {
      const s = chatWith(chat);
      const found = s && keeper.transcript(chat);
      if (!found) throw new Problem('In diesem Chat steht noch nichts.');
      return keep(`context ${chat} ${statSync(found.path).size}`, 10 * 60_000, () =>
        ask(keeper.program(), ['--resume', s.cliSessionId, ...(s.model ? ['--model', s.model] : [])], found.cwd, async (request) => parts(await request('get_context_usage', { detail: 'summary' }))));
    }
    case 'btw': return aside(order, keeper);
    case 'agent': {
      const found = keeper.transcript(chat);
      const steps = found && agentSteps(found.path, order.agent);
      if (!steps) throw new Problem('Von diesem Subagent ist nichts mehr da.');
      return steps;
    }
    case 'output': {
      const found = keeper.transcript(chat);
      const output = found && taskOutput(found.path, order.task);
      if (!output) throw new Problem('Zu dieser Aufgabe gibt es keine Ausgabe.');
      return output;
    }
    case 'search': return keeper.search(order.q);
    case 'prefs': {
      if (!['away', 'always', 'never'].includes(order.done)) throw new Problem('Diese Einstellung kenne ich nicht.');
      savePrefs({ done: order.done });
      return {};
    }
    case 'health': return { pc: hostname(), claude: keeper.program().match(/\d+\.\d+\.\d+/)?.[0] ?? '', at: Date.now(), done: wanted(), ...keeper.health() };
    default: throw new Problem('Das kenne ich nicht. Vielleicht ist der Skill auf dem PC älter als die App.');
  }
}
