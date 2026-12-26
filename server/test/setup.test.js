import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { addHooks, removeHooks } from '../../setup.mjs';

const home = mkdtempSync(join(tmpdir(), 'cc-setup-'));
after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));
const setup = (...args) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE/i.test(k)));
  return spawnSync(process.execPath, [fileURLToPath(new URL('../../setup.mjs', import.meta.url)), ...args], { env: { ...env, HOME: home, USERPROFILE: home }, encoding: 'utf8', input: '' });
};

test('hooks of other programs stay as they are', () => {
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] };
  const settings = { model: 'opus', hooks: { Stop: [mine], Notification: [mine] } };
  const before = structuredClone(settings);
  assert.equal(addHooks(settings), true);
  assert.equal(Object.keys(settings.hooks).length, 8);
  assert.deepEqual(settings.hooks.Stop[0], mine);
  assert.equal(addHooks(settings), false); // The second time there is nothing to do.
  settings.hooks.Stop[1].hooks.push({ type: 'command', command: 'echo together' });
  assert.equal(removeHooks(settings), true);
  assert.deepEqual(settings.hooks.Stop[1].hooks, [{ type: 'command', command: 'echo together' }]);
  settings.hooks.Stop.pop();
  assert.deepEqual(settings, before);
  const none = {};
  addHooks(none);
  removeHooks(none);
  assert.deepEqual(none, {});
});

test('it changes nothing when it cannot go on', { skip: process.platform !== 'win32' }, () => {
  assert.match(setup('--yes').stderr, /claude\.com\/claude-code/); // No Claude Code here.
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', 'settings.json'), '{ broken');
  assert.match(setup('--yes').stderr, /settings\.json/);
  assert.equal(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'), '{ broken');
  writeFileSync(join(home, '.claude', 'settings.json'), '{}');
  assert.match(setup().stderr, /--yes/); // Nobody there to say yes.
  assert.match(setup('--yes', '--server', 'http://example.com').stderr, /--server/);
  assert.equal(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'), '{}');
  assert.ok(!existsSync(join(home, '.claude', 'skills')) && !existsSync(join(home, '.claude-connect')));
});
