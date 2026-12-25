// The side panel of the app: the plan, changed files and settings of a chat, plus the commands it knows. Only made while the
// user has the panel open. Reads files on this PC, so it costs no tokens.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { clean, clip, describe, eventsOf, followPlan, readRows, toolName } from './live.mjs';
import { isPrivate } from './pcfiles.mjs';

const run = promisify(execFile);
const HOME = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
const MOST_FILES = 60;
const MOST_DIFF = 12_000;
const ALL_DIFFS = 250_000;

// ---- Plan

export function planOf(rows) {
  let plan = null;
  for (const row of rows) {
    if (row.isSidechain || row.type !== 'assistant' || !Array.isArray(row.message?.content)) continue;
    for (const { type, name, input } of row.message.content) if (type === 'tool_use') plan = followPlan(plan, name, input) ?? plan;
  }
  return plan?.items ?? [];
}

// ---- What runs in the background

const inside = (text, tag) => text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1].trim() ?? '';

/** Commands and agents that go on while Claude does something else, as the transcript tells it. `open`: Claude Code still runs. */
export function tasksOf(rows, open) {
  const calls = new Map();
  const tasks = new Map();
  let at = 0; // Some rows come without a time.
  for (const row of rows) {
    at = Date.parse(row.timestamp) || at;
    const content = row.message?.content;
    if (row.type === 'assistant' && !row.isSidechain && Array.isArray(content)) {
      for (const b of content) if (b.type === 'tool_use') calls.set(b.id, b);
    }
    if (row.type === 'user' && !row.isSidechain && Array.isArray(content)) {
      const task = row.toolUseResult?.backgroundTaskId ?? (row.toolUseResult?.isAsync ? row.toolUseResult.agentId : null);
      const call = calls.get(content.find((b) => b.type === 'tool_result')?.tool_use_id);
      if (task) {
        const input = call?.input ?? {};
        const name = clip(clean(input.description || input.command || 'Hintergrundaufgabe'), 120).replaceAll('\n', ' ');
        tasks.set(task, { id: String(task), name, kind: input.command ? 'command' : 'agent', state: 'running', at, end: 0 });
      }
      // Stopped by Claude itself.
      if (/^(TaskStop|KillShell)$/.test(call?.name ?? '')) {
        const t = tasks.get(call.input?.task_id ?? call.input?.shell_id);
        if (t?.state === 'running') Object.assign(t, { state: 'stopped', end: at });
      }
    }
    const note = row.type === 'attachment' ? row.attachment?.prompt : row.type === 'queue-operation' ? row.content : typeof content === 'string' ? content : content?.[0]?.text;
    if (typeof note !== 'string' || !note.includes('<task-notification>')) continue;
    for (const part of note.split('<task-notification>').slice(1)) {
      const t = tasks.get(inside(part, 'task-id'));
      const state = { completed: 'done', failed: 'failed', killed: 'stopped', stopped: 'stopped' }[inside(part, 'status')];
      if (t && state) Object.assign(t, { state, end: at });
    }
  }
  const all = [...tasks.values()].reverse();
  for (const t of all) if (t.state === 'running' && !open) t.state = 'stopped';
  const is = (state) => all.filter((t) => t.state === state);
  return {
    tasks: [...is('running'), ...all.filter((t) => t.state !== 'running')].slice(0, 25),
    tasksDone: is('done').length + is('stopped').length, tasksFailed: is('failed').length,
  };
}

// ---- Subagents

const agentFolder = (transcript) => join(transcript.replace(/\.jsonl$/, ''), 'subagents');
const agentKnown = new Map(); // What was read of each agent so far, by path.

/** Follows the transcript of one agent. Only what is new gets read. */
function lookAtAgent(path) {
  const old = agentKnown.get(path) ?? { next: 0, from: 0, to: 0, tools: 0, model: '', last: '', over: false };
  const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  if (size === old.next) return old;
  const { rows, next } = readRows(path, old.next);
  const now = { ...old, next };
  for (const row of rows) {
    const at = Date.parse(row.timestamp) || 0;
    now.from ||= at;
    now.to = Math.max(now.to, at);
    if (row.type === 'user') now.over = false;
    if (row.type !== 'assistant' || !Array.isArray(row.message?.content)) continue;
    if (row.message.model && row.message.model !== '<synthetic>') now.model = row.message.model;
    now.over = /^(end_turn|stop_sequence|refusal)$/.test(row.message.stop_reason ?? '');
    for (const b of row.message.content) {
      if (b.type !== 'tool_use') continue;
      now.tools++;
      const { title } = describe(b.name, b.input ?? {}, row.cwd);
      now.last = clip(`${toolName(b.name)} ${clean(title)}`.trim(), 160).replaceAll('\n', ' ');
    }
  }
  agentKnown.set(path, now);
  return now;
}

/** How each tool call of the main conversation ended. */
function resultsOf(rows) {
  const results = new Map();
  for (const row of rows) {
    if (row.type !== 'user' || row.isSidechain || row.toolUseResult?.isAsync || !Array.isArray(row.message?.content)) continue;
    for (const b of row.message.content) if (b.type === 'tool_result') results.set(b.tool_use_id, b.is_error ? 'failed' : 'done');
  }
  return results;
}

/** Agents this chat has started, newest first. `tasks` knows how those in the background ended, `open` is whether Claude Code still runs. */
function agentsOf(results, transcript, tasks, open) {
  const folder = agentFolder(transcript);
  const found = list(folder).flatMap(({ name }) => {
    const id = name.match(/^agent-([\w-]+)\.meta\.json$/)?.[1];
    try {
      const at = id && statSync(join(folder, name)).mtimeMs;
      return id ? [{ id, at }] : [];
    } catch {
      return [];
    }
  }).sort((a, b) => b.at - a.at);
  const agents = found.slice(0, 20).flatMap(({ id }) => {
    try {
      const meta = JSON.parse(readFileSync(join(folder, `agent-${id}.meta.json`), 'utf8'));
      const seen = lookAtAgent(join(folder, `agent-${id}.jsonl`));
      const told = tasks.find((t) => t.id === id)?.state ?? results.get(meta.toolUseId);
      const state = told && told !== 'running' ? told : seen.over ? 'done' : open ? 'running' : 'stopped';
      return [{
        id, name: clip(clean(meta.description || 'Subagent'), 120).replaceAll('\n', ' '), type: clip(clean(meta.agentType ?? ''), 60),
        model: seen.model || String(meta.model ?? ''), state, at: seen.from, end: state === 'running' ? 0 : seen.to, tools: seen.tools, last: seen.last,
      }];
    } catch {
      return []; // Just being written.
    }
  });
  return { agents, agentsTotal: found.length };
}

/** What an agent did, as events of the live view. */
export function agentSteps(transcript, id) {
  const path = join(agentFolder(transcript), `agent-${id}.jsonl`);
  if (!/^[\w-]{4,60}$/.test(id ?? '') || !existsSync(path)) return null;
  const hidden = [];
  const state = {};
  // The phone needs an overview, not every byte.
  const short = (e) => (e.k === 'result' ? { ...e, t: clip(e.t, 500) } : e.k === 'tool' && e.t ? { ...e, t: clip(e.t, 800) } : e);
  const events = readRows(path, null).rows.flatMap((row) => eventsOf(row, hidden, state, true)).map(short);
  let room = 150_000;
  const kept = [];
  for (const e of events.reverse()) {
    room -= JSON.stringify(e).length;
    if (room < 0 || kept.length >= 120) break;
    kept.unshift(e);
  }
  return { events: kept.map((e, i) => ({ n: i + 1, ...e })), more: events.length > kept.length };
}

/** The end of what a background command has written. Claude Code names the file when it starts the command. */
export function taskOutput(transcript, id) {
  if (!/^[\w-]{4,60}$/.test(id ?? '')) return null;
  for (const row of readRows(transcript, null).rows.reverse()) {
    if (row.type !== 'user' || row.toolUseResult?.backgroundTaskId !== id) continue;
    const text = (row.message?.content ?? []).map((b) => (typeof b.content === 'string' ? b.content : (b.content ?? []).map((c) => c.text ?? '').join(''))).join('');
    const path = text.match(/written to:\s*(.+?\.output)\b/)?.[1];
    if (!path || !existsSync(path)) return null;
    const { size } = statSync(path);
    const file = openSync(path, 'r');
    try {
      const bytes = Buffer.alloc(Math.min(size, 24_000));
      readSync(file, bytes, 0, bytes.length, size - bytes.length);
      const all = bytes.toString('utf8');
      // The first line may be cut off, and with it something that would have to be hidden.
      return { text: clean(size > bytes.length ? all.slice(all.indexOf('\n') + 1) : all).slice(-16_000), size };
    } finally {
      closeSync(file);
    }
  }
  return null;
}

// ---- Changed files

const git = async (cwd, ...args) =>
  (await run('git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', '-C', cwd, ...args],
    { timeout: 8000, maxBuffer: 8_000_000, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })).stdout;

const count = (diff, mark) => diff.split('\n').filter((l) => l[0] === mark && !l.startsWith(mark.repeat(3))).length;

function newFile(path) {
  if (statSync(path).size > 200_000) return { diff: '', add: 0 };
  const bytes = readFileSync(path);
  if (bytes.includes(0)) return { diff: '', add: 0 };
  const lines = bytes.toString('utf8').replace(/\r?\n$/, '').split(/\r?\n/);
  return { diff: lines.map((l) => `+${l}`).join('\n'), add: lines.length };
}

async function gitChanges(cwd) {
  const [branch, top, hasCommit] = await Promise.all([
    git(cwd, 'branch', '--show-current').then((t) => t.trim()), git(cwd, 'rev-parse', '--show-toplevel').then((t) => t.trim()),
    git(cwd, 'rev-parse', '--verify', 'HEAD').then(() => true, () => false),
  ]);
  const parts = (await git(top, 'status', '--porcelain', '-z', '-uall')).split('\0').filter(Boolean);
  const files = [];
  const changed = [];
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const mark = parts[i].slice(0, 2);
    const path = parts[i].slice(3);
    if (/[RC]/.test(mark)) i++; // The old name follows.
    total++;
    if (files.length >= MOST_FILES) continue;
    const kind = mark === '??' || mark.includes('A') ? 'new' : mark.includes('D') ? 'deleted' : 'changed';
    const file = { path, kind, add: 0, del: 0, diff: '' };
    files.push(file);
    if (isPrivate(path)) {
      file.hidden = true;
      continue;
    }
    if (mark !== '??' && hasCommit) {
      changed.push(file);
      continue;
    }
    try {
      Object.assign(file, newFile(join(top, path)));
    } catch {} // Gone or locked in the meantime. The name is still useful.
  }
  while (changed.length) {
    await Promise.all(changed.splice(0, 6).map(async (file) => {
      try {
        const diff = await git(top, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', 'HEAD', '--', file.path);
        const body = diff.indexOf('\n@@');
        file.diff = body < 0 ? '' : diff.slice(body + 1).trimEnd();
        file.add = count(file.diff, '+');
        file.del = count(file.diff, '-');
      } catch {}
    }));
  }
  const log = hasCommit ? await git(cwd, 'log', '-20', '--format=%h%x1f%ct%x1f%an%x1f%s', '--shortstat').catch(() => '') : '';
  const commits = [];
  for (const line of log.split('\n')) {
    const [id, at, by, title] = line.split('\x1f');
    if (title !== undefined) commits.push({ id, at: Number(at) * 1000, by: clip(by, 60), title: clip(clean(title), 200), files: 0, add: 0, del: 0 });
    else if (commits.length && line.includes('changed')) {
      const n = (word) => Number(line.match(new RegExp(`(\\d+) ${word}`))?.[1] ?? 0);
      Object.assign(commits.at(-1), { files: n('file'), add: n('insertion'), del: n('deletion') });
    }
  }
  return { branch, files, total, commits, from: 'git' };
}

/** Without git: what Claude edited in this chat, as far as the last part of the transcript shows. */
function editsOf(rows, cwd) {
  const files = new Map();
  for (const row of rows) {
    if (row.type !== 'assistant' || !Array.isArray(row.message?.content)) continue;
    for (const { type, name, input } of row.message.content) {
      if (type !== 'tool_use' || !['Write', 'Edit', 'MultiEdit'].includes(name) || !input?.file_path) continue;
      const { title, body, lang } = describe(name, input, row.cwd ?? cwd);
      const diff = lang === 'diff' ? body : String(body ?? '').split('\n').map((l) => `+ ${l}`).join('\n');
      const old = files.get(title);
      files.delete(title); // The newest goes last.
      const file = { path: title, kind: name === 'Write' ? 'new' : old?.kind ?? 'changed', diff: old && name !== 'Write' ? `${old.diff}\n@@\n${diff}` : diff };
      if (isPrivate(title)) Object.assign(file, { hidden: true, diff: '' });
      files.set(title, { ...file, add: count(file.diff, '+'), del: count(file.diff, '-') });
    }
  }
  const list = [...files.values()].reverse();
  return { branch: '', files: list.slice(0, MOST_FILES), total: list.length, commits: [], from: 'chat' };
}

// ---- Commands

/** Name and description from the head of a skill or command file. */
function about(path, fallback) {
  const head = readFileSync(path, 'utf8').slice(0, 6000).match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
  const field = (name) => head.match(new RegExp(`^${name}:[ \\t]*(?:[>|][-+]?[ \\t]*\\r?\\n)?[ \\t]*(.+)$`, 'm'))?.[1].trim().replace(/^(["'])(.*)\1$/, '$2');
  if (/^(user-invocable:\s*false)/m.test(head)) return null;
  return { name: field('name') || fallback, text: clean(field('description') ?? '').replace(/^(.{100})[\s\S]+$/, '$1…') };
}

const list = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []);

function commandsIn(root, prefix = '') {
  const found = [];
  const add = (path, fallback) => {
    try {
      const c = about(path, fallback);
      // Claude Code calls them by folder or file name.
      if (c) found.push({ name: prefix + fallback, text: c.text });
    } catch {}
  };
  for (const d of list(join(root, 'skills'))) if (existsSync(join(root, 'skills', d.name, 'SKILL.md'))) add(join(root, 'skills', d.name, 'SKILL.md'), d.name);
  for (const f of list(join(root, 'commands'))) if (f.name.endsWith('.md')) add(join(root, 'commands', f.name), basename(f.name, '.md'));
  return found;
}

const known = new Map();
/** Skills and commands of the user, the project and switched-on plugins. */
export function commandsOf(cwd) {
  const kept = known.get(cwd);
  if (kept && Date.now() - kept.at < 10 * 60_000) return kept.commands;
  const found = [...commandsIn(join(cwd, '.claude')), ...commandsIn(HOME)];
  try {
    const on = JSON.parse(readFileSync(join(HOME, 'settings.json'), 'utf8')).enabledPlugins ?? {};
    const { plugins } = JSON.parse(readFileSync(join(HOME, 'plugins', 'installed_plugins.json'), 'utf8'));
    for (const [id, installs] of Object.entries(plugins)) {
      const path = installs.at(-1)?.installPath;
      if (on[id] && path) found.push(...commandsIn(path, `${id.split('@')[0]}:`));
    }
  } catch {}
  const commands = [...new Map(found.reverse().map((c) => [c.name, c])).values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 300);
  known.set(cwd, { at: Date.now(), commands });
  return commands;
}

// ---- All of it

const told = new Map(); // What the transcript of a chat said when it was last read, by path.
/** Plan and tasks. Read again only when the chat has gone on. */
function storyOf(transcript, open) {
  const size = statSync(transcript, { throwIfNoEntry: false })?.size ?? 0;
  const old = told.get(transcript);
  if (old?.size === size && old.open === open) return old;
  const { rows } = size ? readRows(transcript, null) : { rows: [] };
  const story = { size, open, plan: planOf(rows), running: tasksOf(rows, open), results: resultsOf(rows) };
  told.clear(); // The phone shows one panel at a time.
  told.set(transcript, story);
  return story;
}

/**
 * `s` is what the PC stores about the chat. `own` are commands of Claude Code itself that work right now, `open` whether it runs. `quick` leaves out
 * the changed files, which can take long on a busy PC. */
export async function panelOf(s, cwd, transcript, { own, open, quick = false }) {
  const { plan, running, results } = storyOf(transcript, open);
  const changes = quick ? { branch: '', files: [], total: 0, commits: [], from: 'later' } : await gitChanges(cwd).catch(() => editsOf(readRows(transcript, null).rows, cwd)).catch(() => ({ branch: '', files: [], total: 0, commits: [], from: 'chat' }));
  let room = ALL_DIFFS;
  for (const file of changes.files) {
    // Only the start of long ones. What is cut off right after it cannot be half a password then.
    const most = Math.min(MOST_DIFF, Math.max(room, 0));
    const text = most ? clean(file.diff.slice(0, MOST_DIFF + 5000)) : '';
    file.diff = text.length > most ? `${text.slice(0, most)}\n… gekürzt …` : text;
    if (!most) file.diff = '';
    room -= file.diff.length;
  }
  const panel = {
    plan, ...running, ...agentsOf(results, transcript, running.tasks, open), ...changes, folder: cwd,
    model: String(s.model ?? ''), effort: String(s.effort ?? ''), mode: String(s.permissionMode ?? 'default'),
    commands: [...own, ...commandsOf(cwd)],
  };
  return { hash: createHash('sha256').update(JSON.stringify(panel)).digest('hex').slice(0, 16), panel };
}
