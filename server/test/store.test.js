import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { openStore } from '../../skill/text-me/store.mjs';

const folder = mkdtempSync(join(tmpdir(), 'cc-store-'));
after(() => rmSync(folder, { recursive: true, force: true }));

test('everything is still there after a restart, large files stay out of memory, and what is over is gone', async () => {
  const file = join(folder, 'a.sqlite');
  let s = await openStore(file);
  const big = 'x'.repeat(200_000);
  s(['RPUSH', 'cc:m:1', '{"a":"ä"}', 'b']);
  s(['HSET', 'cc:index', 'a|x', '1', 'b|y', '2']);
  s(['SET', 'cc:f:1', big, 'EX', '1000']);
  s(['SET', 'cc:short', 'x', 'EX', '-1']);
  assert.equal(s.data.get('cc:f:1').value, undefined);
  assert.equal(s(['GET', 'cc:f:1']), big);
  s.close();
  s = await openStore(file);
  assert.deepEqual(s(['LRANGE', 'cc:m:1', '0', '-1']), ['{"a":"ä"}', 'b']);
  assert.deepEqual(s(['HGETALL', 'cc:index']), ['a|x', '1', 'b|y', '2']);
  assert.equal(s(['GET', 'cc:f:1']), big);
  assert.ok(s(['TTL', 'cc:f:1']) > 900);
  assert.equal(s(['GET', 'cc:short']), null);
  s(['EXPIRE', 'cc:f:1', '2000']);
  assert.equal(s(['GETDEL', 'cc:f:1']), big);
  s(['HDEL', 'cc:index', 'a|x']);
  s(['LTRIM', 'cc:m:1', '-1', '-1']);
  s.close();
  s = await openStore(file);
  assert.equal(s(['EXISTS', 'cc:f:1']), 0);
  assert.deepEqual(s(['HGETALL', 'cc:index']), ['b|y', '2']);
  assert.deepEqual(s(['LRANGE', 'cc:m:1', '0', '-1']), ['b']);
  s.close();
});

test('a crash loses no message, also while the live view of a chat keeps changing', async () => {
  const file = join(folder, 'c.sqlite');
  const { spawn } = await import('node:child_process');
  const code = `import { openStore } from ${JSON.stringify(new URL('../../skill/text-me/store.mjs', import.meta.url).href)};
    const s = await openStore(${JSON.stringify(file)});
    s(['RPUSH', 'cc:l:1', 'live']);
    setTimeout(() => { s(['RPUSH', 'cc:m:1', 'text']); s(['HSET', 'cc:index', '1|last', '1']); s(['RPUSH', 'cc:l:1', 'live']); }, 1800);
    setTimeout(() => s(['HSET', 'cc:index', '1|read', '1']), 2000);
    setTimeout(() => process.kill(process.pid, 'SIGKILL'), 3800);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'inherit' });
  await new Promise((done) => child.on('close', done));
  const s = await openStore(file);
  assert.deepEqual(s(['LRANGE', 'cc:m:1', '0', '-1']), ['text']);
  assert.deepEqual(s(['HGETALL', 'cc:index']), ['1|last', '1', '1|read', '1']);
  s.close();
});

test('it is written by itself a moment later, and only one process has it', async () => {
  const file = join(folder, 'b.sqlite');
  const s = await openStore(file);
  s(['SET', 'cc:a', '1']);
  await new Promise((r) => setTimeout(r, 1800));
  await assert.rejects(openStore(file), /locked/);
  s.close();
  const again = await openStore(file);
  assert.equal(again(['GET', 'cc:a']), '1');
  assert.throws(() => again(['LRANGE', 'cc:a', '0', '-1']), /is a string/);
  assert.throws(() => again(['FLUSHALL']), /does not know/);
  again.close();
});
