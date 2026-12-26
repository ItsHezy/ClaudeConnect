// The live view: turns what Claude Code writes into its transcript into short events for the app.
// Reading a file costs no tokens, and Claude does not notice it.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { extname } from 'node:path';
import { isBusy, isHosted, readState, writeState } from './lib.mjs';
import { filesIn } from './pcfiles.mjs';

const BACKLOG = 250; // Events shown when a chat is opened on the phone.
const FIRST_LOOK = 6_000_000; // Bytes at the end of the transcript searched for them.
const MOST_WAITING = 300;
/** Rows whose uuid starts like this are texts from the phone. The app has them already. */
export const PHONE_ROW = 'cc7e87ed-';
export const isCommand = (text) => /^\/[a-z][\w:-]*(\s|$)/i.test(text);

// ---- Text that may leave this PC

const VALUE = String.raw`(?=[^\s"',;()]*\d)[^\s"',;()$]{12,}`;
const SECRETS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[hidden]'],
  [/\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[A-Z0-9]{16}|AIza[\w-]{30,}|vc[a-z]_\w{20,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,})/g, '[hidden]'],
  [/\b(Bearer\s+)[\w.~+/-]{16,}=*/gi, '$1[hidden]'],
  [/(\w+:\/\/[^\s:/@]+:)[^\s@/]+@/g, '$1[hidden]@'],
  [/^(\s*(?:export\s+)?[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS)[A-Z0-9_]*=["']?)[^\s"'$][^\s"']{3,}/gm, '$1[hidden]'],
  [new RegExp(String.raw`((?:password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key)[\w-]*["']?\s*[:=]\s*["']?)${VALUE}`, 'gi'), '$1[hidden]'],
];

/** Hides what looks like a password or key, and drops terminal colour codes. Not a guarantee. */
export const clean = (text) =>
  SECRETS.reduce((t, [pattern, by]) => t.replace(pattern, by), String(text ?? '').replace(/\u001b\[[\d;?]*[A-Za-z]/g, ''))
    .replaceAll('\r\n', '\n').trim();

/** Keeps the start and the end. */
export function clip(text, max) {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.7);
  const tail = max - head;
  return `${text.slice(0, head)}\n… ${text.length - max} Zeichen ausgelassen …\n${text.slice(-tail)}`;
}

/** What Claude says. Also used for the message at the end of a turn, so the app can match the two. */
export const spoken = (text) => clip(clean(text), 7000);

// ---- Tools

const NAMES = { update_plan: 'Plan', TodoWrite: 'Plan', Task: 'Agent', AskUserQuestion: 'Frage', ExitPlanMode: 'Plan fertig' };
const lines = (text, mark) => String(text ?? '').split('\n').map((l) => mark + l).join('\n');

/** How full the conversation is: what the last answer had to read, plus what it added. */
export function contextOf(rows) {
  const last = rows.findLast((r) => r.type === 'assistant' && !r.isSidechain && r.message?.usage && r.message.model !== '<synthetic>');
  const u = last?.message.usage;
  return u ? (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0) : 0;
}

const IS_PLAN = /(^|__)(update_plan|TodoWrite)$/;

/** Some versions of Claude Code keep the list with one tool for a new step and one for changes. Steps are numbered from 1. */
function followTask(plan, name, input) {
  let items = (plan?.items ?? []).map((i) => ({ ...i }));
  const made = plan?.made ?? 0;
  if (name === 'TaskCreate') {
    if (items.every((i) => i.state === 'completed')) items = []; // A new list.
    items.push({ text: clip(clean(input.subject), 200), state: 'pending', id: String(made + 1) });
    return { intro: '', items: items.slice(-30), made: made + 1 };
  }
  const item = items.find((i) => i.id && i.id === String(input.taskId));
  if (item && input.subject) item.text = clip(clean(input.subject), 200);
  if (item && input.status) item.state = input.status;
  return { intro: plan?.intro ?? '', items: items.filter((i) => i.state !== 'deleted'), made };
}

/** Follows Claude's list of steps the way the app on the PC does: whole lists, "next step", "steps 1 and 2 are done". Null for other tools. */
export function followPlan(plan, name, input) {
  if (/^Task(Create|Update)$/.test(name) && input) return followTask(plan, name, input);
  if (!IS_PLAN.test(name) || !input) return null;
  const list = input.items ?? input.todos;
  const items = Array.isArray(list)
    ? list.filter((i) => i?.content).slice(0, 30).map((i) => ({ text: clip(clean(i.content), 200), state: i.status ?? 'pending' }))
    : (plan?.items ?? []).map((i) => ({ ...i }));
  const at = (n) => items[Number(n) - 1];
  for (const n of input.done ?? []) if (at(n)) at(n).state = 'completed';
  if (input.advance) {
    const now = items.find((i) => i.state === 'in_progress');
    if (now) now.state = 'completed';
    const next = items.find((i) => i.state === 'pending');
    if (next) next.state = 'in_progress';
  }
  if (at(input.start)) at(input.start).state = 'in_progress';
  return { intro: Array.isArray(list) ? clip(clean(input.intro ?? ''), 400) : plan?.intro ?? '', items };
}

export function describe(tool, input, cwd) {
  const short = (path) => {
    const p = String(path ?? '').replaceAll('\\', '/');
    const root = `${String(cwd ?? '').replaceAll('\\', '/')}/`;
    return p.toLowerCase().startsWith(root.toLowerCase()) ? p.slice(root.length) : p;
  };
  const lang = extname(String(input.file_path ?? '')).slice(1).toLowerCase();
  switch (tool) {
    case 'Bash': return { title: input.description, body: input.command, lang: 'bash' };
    case 'PowerShell': return { title: input.description, body: input.command, lang: 'powershell' };
    case 'Read': return { title: short(input.file_path) };
    case 'Write': return { title: short(input.file_path), body: input.content, lang };
    case 'Edit':
      return { title: short(input.file_path), body: `${lines(input.old_string, '- ')}\n${lines(input.new_string, '+ ')}`, lang: 'diff' };
    case 'MultiEdit':
      return {
        title: short(input.file_path), lang: 'diff',
        body: (input.edits ?? []).map((e) => `${lines(e.old_string, '- ')}\n${lines(e.new_string, '+ ')}`).join('\n@@\n'),
      };
    case 'Glob': case 'Grep': return { title: [input.pattern, input.path && `in ${short(input.path)}`].filter(Boolean).join(' ') };
    case 'WebFetch': return { title: input.url };
    case 'WebSearch': return { title: input.query };
    case 'Skill': return { title: input.skill };
    case 'Task': case 'Agent': return { title: input.description, body: input.prompt, lang: 'text' };
    case 'AskUserQuestion':
      return {
        title: (input.questions ?? []).map((q) => q.header || q.question).join(', '), lang: 'text',
        body: (input.questions ?? []).map((q) => [q.question, ...(q.options ?? []).map((o) => `  • ${o.label}`)].join('\n')).join('\n\n'),
      };
    default: {
      return { title: input.description, body: Object.keys(input).length ? JSON.stringify(input, null, 2) : '', lang: 'json' };
    }
  }
}

export function toolName(name) {
  const [, server, tool] = name.match(/^mcp__(.+?)__(.+)$/) ?? [null, '', name];
  if (NAMES[tool]) return NAMES[tool];
  return server && !/^[\da-f-]{30,}$/.test(server) ? `${server.replaceAll('_', ' ')}: ${tool}` : tool;
}

// ---- Transcript rows

/** The desktop app writes this for every open call when somebody looks at the chat there. The one who works on it here does not notice. */
const GIVEN_UP = /^\[Tool call interrupted: [\s\S]*\]$/;
const shortId = (id) => String(id ?? '').slice(-14);
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : (content ?? []).map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[Bild]' : '')).filter(Boolean).join('\n');

/** "claude-opus-5-6[1m]" as people say it. */
const modelName = (id) => id.replace(/^claude-/, '').replace(/\[\w+\]$/, '').replace(/-\d{8}$/, '')
  .replace(/^([a-z]+)-(\d+)(?:-(\d+))?$/, (_, name, a, b) => `${name[0].toUpperCase()}${name.slice(1)} ${a}${b ? `.${b}` : ''}`);

/** The user's own words, without what Claude Code puts in their place. */
function typed(text) {
  const command = text.match(/<command-name>\s*(\S+)\s*<\/command-name>/)?.[1];
  if (command) return [command, text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim()].filter(Boolean).join(' ');
  const bare = text.replace(/<(system-reminder|ide_\w+)>[\s\S]*?<\/\1>/g, '').trim();
  return /^(<|\[(Image|SYSTEM NOTIFICATION|Request interrupted))/.test(bare) ? '' : bare;
}

/** One transcript row as events. `hidden` collects tools that are not worth showing, `state.plan` is the list of steps so far, `state.works` whether Claude is still at it here. */
export function eventsOf(row, hidden, state = {}, side = false) {
  if (Boolean(row.isSidechain) !== side) return [];
  const at = Date.parse(row.timestamp) || 0;
  const prompt = (text) => {
    const t = clip(clean(typed(text)), 4000);
    if (!t) return [];
    const model = t.match(/^\/model\s+(\S+)$/)?.[1];
    return [model ? { at, k: 'note', t: `Modell: ${modelName(model)}` } : { at, k: 'user', t }];
  };
  if (row.type === 'system' && row.subtype === 'compact_boundary') return [{ at, k: 'note', t: 'Unterhaltung verdichtet, um Platz zu schaffen' }];
  if (row.type === 'attachment' && row.attachment?.type === 'queued_command') {
    if (row.attachment.source_uuid?.startsWith(PHONE_ROW)) return [];
    return typeof row.attachment.prompt === 'string' ? prompt(row.attachment.prompt) : [];
  }
  const content = row.message?.content;
  if (row.type === 'user') {
    const results = Array.isArray(content) ? content.filter((b) => b.type === 'tool_result') : [];
    if (results.length) {
      return results.filter((b) => !hidden.includes(shortId(b.tool_use_id)) && !(state.works && GIVEN_UP.test(textOf(b.content)))).map((b) => ({
        at, k: 'result', id: shortId(b.tool_use_id), ok: !b.is_error,
        t: clip(clean(textOf(b.content)), 1800).replace(/^The user doesn't want to proceed with this tool use\.[\s\S]*$/, 'Abgebrochen').replace(GIVEN_UP, 'Abgebrochen'),
      }));
    }
    if (row.uuid?.startsWith(PHONE_ROW)) return [];
    if (row.isMeta || row.isCompactSummary || (row.origin && row.origin.kind !== 'human')) return [];
    if (/^\[Request interrupted/.test(textOf(content))) return [{ at, k: 'note', t: 'Gestoppt' }];
    return prompt(textOf(content));
  }
  if (row.type !== 'assistant' || !Array.isArray(content)) return [];
  return content.flatMap((b) => {
    if (b.type === 'text') {
      const t = spoken(b.text);
      // Claude Code puts this in where a turn was cut off.
      if (!t || t === 'No response requested.') return [];
      const files = filesIn(b.text, row.cwd);
      return [{ at, k: 'text', t, ...(files.length && { files }) }];
    }
    if (b.type !== 'tool_use') return [];
    const input = b.input ?? {};
    // Texts to the phone are already in the chat.
    if (/text-me\/connect\.mjs["']?\s+(send|ask)\b/.test(String(input.command ?? '').replaceAll('\\', '/'))) {
      hidden.push(shortId(b.id));
      return [];
    }
    const plan = followPlan(state.plan, b.name, input);
    if (plan) {
      hidden.push(shortId(b.id));
      state.plan = plan;
      return plan.items.length ? [{ at, k: 'plan', t: JSON.stringify(plan) }] : [];
    }
    const { title, body, lang } = describe(b.name, input, row.cwd);
    return [{
      at, k: 'tool', id: shortId(b.id), name: toolName(b.name), title: clip(clean(title), 300).replaceAll('\n', ' '),
      ...(body && { t: clip(clean(body), 3000), lang: lang || 'text' }),
    }];
  });
}

/** Complete rows after byte `from`, and where the next read starts. */
export function readRows(path, from, look = FIRST_LOOK) {
  const file = openSync(path, 'r');
  try {
    const { size } = fstatSync(file);
    if (from !== null && size < from) from = null; // Another or a rewritten file.
    const first = from === null;
    const start = first ? Math.max(0, size - look) : from;
    if (size === start) return { rows: [], next: start, first };
    const bytes = Buffer.alloc(size - start);
    const got = readSync(file, bytes, 0, bytes.length, start);
    const end = bytes.lastIndexOf(10, got - 1) + 1;
    const rows = [];
    for (const line of bytes.toString('utf8', 0, end).split('\n')) {
      // Cheap filter first: most rows are bookkeeping and can be large.
      if (!/"type":"(user|assistant|system|attachment)"/.test(line) && !line.includes('<task-notification>')) continue;
      try {
        rows.push(JSON.parse(line));
      } catch {} // Cut off at the start of a first look.
    }
    return { rows, next: start + end, first };
  } finally {
    closeSync(file);
  }
}

const stopIn = (rows) => {
  const stop = rows.findLast((r) => r.type === 'user' && !r.isSidechain && /^\[Request interrupted/.test(textOf(r.message?.content)));
  return stop ? Date.parse(stop.timestamp) || 0 : 0;
};
/** When the user last stopped Claude, as far as the end of the transcript tells. */
export const lastStop = (path) => stopIn(readRows(path, null, 20_000).rows);

/** Notices when the user stops Claude on the PC. Not every version of Claude Code has a hook for that. */
export function watchStops(path) {
  let next = null;
  return () => {
    let read;
    try {
      read = readRows(path, next);
    } catch {
      return 0;
    }
    next = read.next;
    return stopIn(read.rows);
  };
}

/**
 * Collects what is new in the transcript of a chat whose live view is on. The events wait in the
 * chat's "mirror" state until the server has them. Returns how many wait.
 */
export function collect(chat, path, live) {
  const m = readState(chat, 'mirror') ?? { lastAt: 0 };
  // Nobody has looked for a while. The next look catches up from here.
  if (live?.on && m.path === path && Date.now() - live.watch > 30 * 60_000) return 0;
  if (!live?.on || !path) {
    if (m.path) writeState(chat, 'mirror', { lastAt: m.lastAt });
    return 0;
  }
  const waiting = (m.out ?? []).filter((e) => e.n > live.total);
  const hidden = [...(m.hidden ?? [])];
  // The server has nothing of this chat (any more), so it gets the last part again.
  const again = live.total === live.base && !waiting.length;
  let read;
  try {
    read = readRows(path, m.path === path && !again ? m.next : null);
  } catch {
    return waiting.length; // Not written yet, or gone.
  }
  const state = { plan: read.first ? null : m.plan, works: isHosted(chat) && isBusy(chat) };
  let fresh = read.rows.flatMap((row) => eventsOf(row, hidden, state));
  // Only the last look at a list in each turn counts.
  fresh = fresh.filter((e, i) => e.k !== 'plan' || fresh.slice(i + 1).find((f) => ['plan', 'user'].includes(f.k))?.k !== 'plan');
  if (read.first) fresh = (again ? fresh : fresh.filter((e) => e.at > m.lastAt)).slice(-BACKLOG);
  if (!fresh.length && m.path === path && m.next === read.next && waiting.length === m.out.length) return waiting.length;

  let n = waiting.at(-1)?.n ?? live.total;
  let out = [...waiting, ...fresh.map((e) => ({ n: ++n, ...e }))];
  // After a long time offline only the newest are worth sending. Their numbers must follow the server's.
  if (out.length > MOST_WAITING) out = out.slice(-MOST_WAITING).map((e, i) => ({ ...e, n: live.total + 1 + i }));
  const lastAt = fresh.reduce((a, e) => Math.max(a, e.at), m.lastAt);
  writeState(chat, 'mirror', { path, next: read.next, out, lastAt, hidden: hidden.slice(-50), plan: state.plan });
  return out.length;
}
