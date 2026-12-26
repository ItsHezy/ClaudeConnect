#!/usr/bin/env node
// Sets up Claude Connect on this PC, or brings it up to date.
//   node setup.mjs            asks before it changes anything
//   node setup.mjs remove     takes everything out again
//   node setup.mjs --server https://…   uses a server of your own on the web as well, see docs/own-server.md
// --yes: do not ask. --no-firewall, --no-autostart: leave that part out. --port: only for tests, because the app always knocks on 47800.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const CLAUDE = join(homedir(), '.claude');
const SKILL = join(CLAUDE, 'skills', 'text-me');
const SETTINGS = join(CLAUDE, 'settings.json');
const DATA = join(homedir(), '.claude-connect');
const CONFIG = join(DATA, 'config.json');
const APP = 'https://github.com/ItsHezy/ClaudeConnect/releases/latest/download/claude-connect.apk';
const RULE = 'Claude Connect';

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const PORT = has('--port') ? Number(args[args.indexOf('--port') + 1]) : 47800;

const SERVER = has('--server') ? args[args.indexOf('--server') + 1] ?? '' : null;

const isGerman = Intl.DateTimeFormat().resolvedOptions().locale.startsWith('de');
const t = (english, german) => (isGerman ? german : english);
const [bold, green, dim] = process.stdout.isTTY ? [1, 32, 2].map((n) => (s) => `\x1b[${n}m${s}\x1b[0m`) : [String, String, String];
const done = (text) => console.log(`${green('✓')} ${text}`);
class Stop extends Error {}

async function yes(question, otherwise = true) {
  if (has('--yes')) return otherwise;
  if (!process.stdin.isTTY) throw new Stop(t('Run this in a terminal window, or add --yes.', 'Starte das in einem Terminalfenster oder mit --yes.'));
  const line = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await line.question(`${question} ${otherwise ? t('[Y/n]', '[J/n]') : t('[y/N]', '[j/N]')} `)).trim().toLowerCase();
  line.close();
  return answer ? /^[yj]/.test(answer) : otherwise;
}

// ---- The hooks in Claude Code's settings

const hook = (what, more) => ({ type: 'command', command: `node "$HOME/.claude/skills/text-me/hook.mjs" ${what}`, ...more });
const waits = { asyncRewake: true, timeout: 604_800 }; // Runs next to Claude and holds nothing up.
const HOOKS = {
  SessionStart: hook('idle', waits),
  UserPromptSubmit: hook('busy', waits),
  PostToolUse: hook('busy', waits),
  Stop: hook('idle', waits),
  StopFailure: hook('idle', waits),
  SessionEnd: hook('end', { timeout: 10 }),
  PermissionRequest: hook('ask', { timeout: 43_200 }),
};
const isOurs = (h) => /skills[\\/]+text-me[\\/]+hook\.mjs/.test(h?.command ?? '');

function readSettings() {
  if (!existsSync(SETTINGS)) return {};
  try {
    const value = JSON.parse(readFileSync(SETTINGS, 'utf8').replace(/^\uFEFF/, ''));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw new Stop(t(`${SETTINGS} is not valid JSON. Repair it first, nothing was changed.`, `${SETTINGS} ist kein gültiges JSON. Reparier die Datei zuerst, es wurde nichts geändert.`));
}
/** Keeps what was there before in settings.json.before-claude-connect. */
function writeSettings(settings) {
  mkdirSync(CLAUDE, { recursive: true });
  if (existsSync(SETTINGS)) copyFileSync(SETTINGS, `${SETTINGS}.before-claude-connect`);
  writeFileSync(`${SETTINGS}.new`, `${JSON.stringify(settings, null, 2)}\n`);
  renameSync(`${SETTINGS}.new`, SETTINGS);
}
export function addHooks(settings) {
  let changed = false;
  settings.hooks ??= {};
  for (const [event, entry] of Object.entries(HOOKS)) {
    const groups = (settings.hooks[event] ??= []);
    if (groups.some((g) => g.hooks?.some((h) => h.command === entry.command))) continue;
    groups.push({ hooks: [entry] });
    changed = true;
  }
  return changed;
}
export function removeHooks(settings) {
  let changed = false;
  for (const [event, groups] of Object.entries(settings.hooks ?? {})) {
    const left = groups.map((g) => (g.hooks?.some(isOurs) ? { ...g, hooks: g.hooks.filter((h) => !isOurs(h)) } : g)).filter((g) => !g.hooks || g.hooks.length);
    if (JSON.stringify(left) === JSON.stringify(groups)) continue;
    changed = true;
    if (left.length) settings.hooks[event] = left;
    else delete settings.hooks[event];
  }
  if (changed && !Object.keys(settings.hooks).length) delete settings.hooks;
  return changed;
}

// ---- Windows

const powershell = (...rest) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...rest], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const quoted = (s) => `'${s.replaceAll("'", "''")}'`;
const hasRule = () => powershell('-Command', `[bool](Get-NetFirewallRule -DisplayName ${quoted(RULE)} -ErrorAction SilentlyContinue)`) === 'True';
/** Windows shows its own question for this. False when the user says no there. */
function asAdmin(command) {
  const coded = Buffer.from(command, 'utf16le').toString('base64');
  return spawnSync('powershell.exe', ['-NoProfile', '-Command', `$p = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile -EncodedCommand ${coded}'; exit $p.ExitCode`], { windowsHide: true, stdio: 'ignore' }).status === 0;
}
/** Lets phones in the same network and in the user's own Tailscale network in, and nobody else. */
export const ruleCommand = (port) => `$ErrorActionPreference = 'Stop'; New-NetFirewallRule -DisplayName ${quoted(RULE)} -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${port} -RemoteAddress LocalSubnet,100.64.0.0/10 -Profile Any`;
/** Someone who once said no to Node.js in Windows' question has a rule that counts more than ours. */
const isNodeBlocked = () => powershell('-Command', `[bool](Get-NetFirewallApplicationFilter -Program ${quoted(process.execPath)} -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' })`) === 'True';

// ---- Install

function check() {
  if (process.platform !== 'win32') throw new Stop(t('Claude Connect needs Windows 10 or 11 on the PC.', 'Claude Connect braucht am PC Windows 10 oder 11.'));
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Stop(t(`Claude Connect needs Node.js 22.13 or newer. This is ${process.versions.node}. Get it at https://nodejs.org`, `Claude Connect braucht Node.js 22.13 oder neuer. Das hier ist ${process.versions.node}. Du bekommst es auf https://nodejs.org`));
  // Programs in there only get a private copy of the startup folder.
  if (process.env.CLAUDECODE) throw new Stop(t('Run this in a normal terminal window, not inside Claude.', 'Starte das in einem normalen Terminalfenster, nicht in Claude.'));
  if (!existsSync(CLAUDE)) throw new Stop(t('Claude Code is not set up here yet. Install it, sign in once, then run this again: https://claude.com/claude-code', 'Claude Code ist hier noch nicht eingerichtet. Installier es, melde dich einmal an und starte das hier nochmal: https://claude.com/claude-code'));
  if (existsSync(SKILL) && !existsSync(join(SKILL, 'keeper.mjs'))) throw new Stop(t(`${SKILL} belongs to another skill. Move it away first.`, `${SKILL} gehört zu einem anderen Skill. Verschieb den Ordner zuerst.`));
}

function copySkill() {
  mkdirSync(join(SKILL, 'server'), { recursive: true });
  cpSync(join(HERE, 'skill', 'text-me'), SKILL, { recursive: true });
  for (const part of ['api', 'lib']) {
    // The rooms run on the web only.
    cpSync(join(HERE, 'server', part), join(SKILL, 'server', part), { recursive: true, filter: (from) => !from.endsWith('together.js') });
  }
  writeFileSync(join(SKILL, 'server', 'package.json'), '{ "name": "claude-connect-server", "private": true, "type": "module" }\n');
}

async function install() {
  check();
  if (SERVER !== null && !/^(https:\/\/[^/]+|http:\/\/127\.0\.0\.1:\d+)\/?$/.test(SERVER)) throw new Stop(t('--server needs an address like https://my-server.vercel.app', '--server braucht eine Adresse wie https://mein-server.vercel.app'));
  const settings = readSettings(); // Stops here if the file is broken, before anything has changed.
  const isUpdate = existsSync(CONFIG);
  console.log(`\n${bold('Claude Connect')}\n`);
  if (!isUpdate) {
    console.log(t('This will:', 'Das passiert jetzt:'));
    console.log(t(
      `  - put the skill "text-me" into ${SKILL}\n  - add 7 hooks to ${SETTINGS} (a copy of the file is kept)\n  - start a small background service, now and when you sign in to Windows\n  - open port ${PORT} in the Windows firewall for your own network\n`,
      `  - Der Skill „text-me“ kommt nach ${SKILL}\n  - 7 Hooks kommen in ${SETTINGS} (eine Kopie der Datei bleibt liegen)\n  - Ein kleiner Dienst startet im Hintergrund, jetzt und bei jeder Anmeldung an Windows\n  - Port ${PORT} wird in der Windows-Firewall für dein eigenes Netz geöffnet\n`,
    ));
    console.log(t(
      'A paired phone can do on this PC what Claude Code can do. Only pair your own.\n',
      'Ein gekoppeltes Handy darf an diesem PC alles, was Claude Code darf. Kopple nur dein eigenes.\n',
    ));
  }
  if (!(await yes(isUpdate ? t('Update Claude Connect?', 'Claude Connect aktualisieren?') : t('Go ahead?', 'Einverstanden?')))) return console.log(t('Nothing was changed.', 'Es wurde nichts geändert.'));

  copySkill();
  done(t('Skill installed', 'Skill installiert'));
  mkdirSync(DATA, { recursive: true });
  if (!isUpdate) writeFileSync(CONFIG, JSON.stringify({ token: randomBytes(32).toString('base64url'), home: { on: true, ...(PORT !== 47800 && { port: PORT }) } }, null, 2), { mode: 0o600 });
  if (addHooks(settings)) writeSettings(settings);
  done(t('Hooks added', 'Hooks eingetragen'));

  if (!has('--no-firewall')) {
    const isSet = hasRule() || (console.log(dim(t('  Windows now asks for permission to open the port.', '  Windows fragt jetzt, ob der Port geöffnet werden darf.'))), asAdmin(ruleCommand(PORT)));
    if (isSet) done(t('Firewall opened for your own network', 'Firewall für dein eigenes Netz geöffnet'));
    else console.log(`! ${t('The firewall was not changed. If the phone cannot find the PC, run this again.', 'Die Firewall ist unverändert. Findet das Handy den PC nicht, starte das hier nochmal.')}`);
    if (isNodeBlocked()) console.log(`! ${t('Windows blocks Node.js. Open "Allow an app through Windows Firewall" and tick Node.js.', 'Windows blockiert Node.js. Öffne „Apps über die Windows-Firewall kommunizieren lassen“ und setz den Haken bei Node.js.')}`);
  }
  if (!has('--no-autostart')) {
    powershell('-File', join(HERE, 'skill', 'autostart.ps1'));
    done(t('Starts with Windows', 'Startet mit Windows'));
  }

  const lib = await import(pathToFileURL(join(SKILL, 'lib.mjs')));
  if (SERVER && lib.config().url !== SERVER) {
    lib.saveConfig({ url: SERVER });
    const old = lib.keeper();
    if (lib.isLive(old) && lib.pidAlive(old.pid)) process.kill(old.pid); // It only looks for a server when it starts.
    await lib.sleep(500);
  }
  const { directCode, mainAddress } = await import(pathToFileURL(join(SKILL, 'home.mjs')));
  lib.ensureKeeper();
  const { home, url } = lib.config();
  const isUp = () => lib.keeper()?.v >= lib.KEEPER_VERSION && lib.isLive(lib.keeper()) && (!home?.on || lib.isDoorOpen());
  for (let i = 0; i < 40 && !isUp(); i++) await lib.sleep(500);
  if (!isUp() && lib.isLive(lib.keeper())) throw new Stop(t(`Another program uses port ${home?.port ?? 47800}, which Claude Connect needs. Close it and run this again.`, `Ein anderes Programm belegt Port ${home?.port ?? 47800}, den Claude Connect braucht. Schließ es und starte das hier nochmal.`));
  if (!isUp()) throw new Stop(t(`The background service did not start. The reason may be in ${join(DATA, 'state', 'line.log')}`, `Der Dienst im Hintergrund ist nicht gestartet. Der Grund steht vielleicht in ${join(DATA, 'state', 'line.log')}`));
  done(t('Background service is running', 'Dienst läuft'));

  // Chats from the phone run in a Claude Code of their own, which needs the same sign-in as in a terminal.
  const { models } = await import(pathToFileURL(join(SKILL, 'pocket.mjs')));
  if (await models(lib.program()).then((all) => all.length, () => 0)) done(t('Claude Code answers', 'Claude Code antwortet'));
  else console.log(`! ${t('Claude Code does not answer. Type "claude" in a terminal, update it and sign in once. Until then the phone cannot start chats.', 'Claude Code antwortet nicht. Tipp „claude“ in ein Terminal, aktualisier es und melde dich einmal an. Bis dahin kann das Handy keine Chats starten.')}`);

  const again = `node "${join(SKILL, 'connect.mjs')}" pair`;
  if (home?.phone || url) {
    return console.log(`\n${t(`Up to date.${home?.phone ? ` ${home.phone.name} stays paired.` : ''} For a new code:`, `Alles aktuell.${home?.phone ? ` ${home.phone.name} bleibt gekoppelt.` : ''} Für einen neuen Code:`)}\n  ${again}\n`);
  }
  const address = await mainAddress();
  if (!address) throw new Stop(t(`This PC is not in a network. Connect it, then run:\n  ${again}`, `Dieser PC ist in keinem Netz. Verbinde ihn und starte dann:\n  ${again}`));
  console.log(`\n${bold(t('Now your phone', 'Jetzt dein Handy'))}\n`);
  console.log(t(`  1. Open this on the phone and install the app:\n     ${APP}`, `  1. Öffne das am Handy und installier die App:\n     ${APP}`));
  console.log(t('  2. Be in the same Wi-Fi as this PC and type this code into the app:', '  2. Geh in dasselbe WLAN wie dieser PC und tipp den Code in die App:'));
  console.log(`\n     ${bold(directCode(address).replace(/(.{4})(?=.)/g, '$1 '))}\n`);
  console.log(dim(t(`  The code works for 10 minutes. For a new one: ${again}`, `  Der Code gilt 10 Minuten. Einen neuen gibt es mit: ${again}`)));
  for (const end = Date.now() + 10 * 60_000; Date.now() < end; await lib.sleep(1000)) {
    const { phone } = lib.config().home;
    if (!phone) continue;
    console.log('');
    return done(t(`${phone.name} is connected. Have fun!`, `${phone.name} ist verbunden. Viel Spaß!`));
  }
  console.log(t('\nThe code has run out.', '\nDer Code ist abgelaufen.'));
}

// ---- Remove

async function remove() {
  check();
  if (!(await yes(t('Remove Claude Connect from this PC?', 'Claude Connect von diesem PC entfernen?')))) return;
  const settings = readSettings();
  if (removeHooks(settings)) writeSettings(settings);
  done(t('Hooks removed', 'Hooks entfernt'));
  if (!has('--no-autostart')) powershell('-File', join(HERE, 'skill', 'autostart.ps1'), 'off');
  if (existsSync(join(SKILL, 'lib.mjs'))) {
    const { isLive, keeper, pidAlive } = await import(pathToFileURL(join(SKILL, 'lib.mjs')));
    const now = keeper();
    if (isLive(now) && pidAlive(now.pid)) process.kill(now.pid);
    rmSync(SKILL, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  done(t('Service and skill removed', 'Dienst und Skill entfernt'));
  if (!has('--no-firewall') && hasRule()) {
    if (asAdmin(`$ErrorActionPreference = 'Stop'; Remove-NetFirewallRule -DisplayName ${quoted(RULE)}`)) done(t('Firewall closed', 'Firewall geschlossen'));
  }
  if (existsSync(DATA) && (await yes(t(`Also delete pairing, messages and files from the phone in ${DATA}?`, `Auch Kopplung, Nachrichten und Dateien vom Handy in ${DATA} löschen?`), false))) {
    // The folder of install.ps1, in which this may be running, goes last and may stay behind empty.
    for (const name of readdirSync(DATA)) rmSync(join(DATA, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    done(t('Data deleted', 'Daten gelöscht'));
  }
  console.log(t('You can delete the app on the phone like any other.', 'Die App am Handy löschst du wie jede andere.'));
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await (args[0] === 'remove' ? remove() : install());
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    console.error(`\n${error.message}\n`);
    process.exitCode = 1;
  }
}
