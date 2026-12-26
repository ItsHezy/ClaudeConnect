import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import * as phone from './phone.mjs';

// Claude Connect without any server on the web, as setup.mjs installs it: only this PC and a phone in the same network.
const TOKEN = 'c'.repeat(43);
const CHAT = 'local_alone-test';
const folder = mkdtempSync(join(tmpdir(), 'cc-alone-'));
const file = join(folder, 'config.json');
const config = () => JSON.parse(readFileSync(file, 'utf8'));
process.env.CLAUDE_CONNECT_CONFIG = file;
const PORT = 46000 + Math.floor(Math.random() * 700);

let home;
let lib;
let own;
before(async () => {
  writeFileSync(file, JSON.stringify({ token: TOKEN, home: { on: true, port: PORT } }));
  lib = await import('../../skill/text-me/lib.mjs');
  own = await import('../../skill/text-me/home.mjs');
  home = await own.startHome({ ring: () => {}, database: join(folder, 'db.sqlite'), pause: 100 });
  for (let i = 0; i < 200 && !lib.isDoorOpen(); i++) await lib.sleep(20);
});
after(async () => {
  await home.close();
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

test('the code says where the PC is and shows slips', () => {
  for (const address of ['192.168.178.45', '10.0.0.1', '255.255.255.255', '0.0.0.0', '100.101.102.103']) {
    const code = own.directCode(address);
    assert.match(code, /^[A-HJKMNP-Z2-9]{16}$/);
    assert.deepEqual(phone.readCode(code), { address, secret: code.slice(7) });
  }
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let caught = 0;
  let slips = 0;
  for (let n = 0; n < 40; n++) {
    const code = own.directCode('192.168.178.45');
    for (let i = 0; i < 16; i++) {
      const other = letters[(letters.indexOf(code[i]) + 1 + n % 29) % 31];
      slips++;
      if (!phone.readCode(code.slice(0, i) + other + code.slice(i + 1))) caught++;
    }
  }
  assert.ok(caught / slips > 0.7, `${caught} of ${slips}`);
});

test('nobody gets in without the code', async () => {
  const { secret } = phone.readCode(own.directCode('127.0.0.1'));
  assert.equal(await phone.join(phone.doorstep(PORT), 'Ohne Code'), null);
  assert.equal(await phone.join(phone.doorstep(PORT), 'Falsche Art', secret, 1), null);
  assert.equal(await phone.join(phone.doorstep(PORT), 'Falscher Code', 'AAAAAAAAA', 2), false);
  // Rubbish instead of a key ends the connection.
  const box = phone.doorstep(PORT);
  await box.send(Buffer.from([5, 1, 2, 3]));
  await box.end;
  // Ten tries, then the code is used up, the right one as well.
  for (let i = 0; i < 9; i++) await phone.join(phone.doorstep(PORT), 'Raten', 'AAAAAAAAA', 2);
  assert.equal(await phone.join(phone.doorstep(PORT), 'Zu spät', secret, 2), null);
  assert.equal(config().home.key, undefined);
});

let secret;
test('a phone joins with the code and gets everything straight from the PC', async () => {
  secret = await phone.join(phone.doorstep(PORT), 'Mein Handy', phone.readCode(own.directCode('127.0.0.1')).secret, 2);
  assert.equal(secret.length, 32);
  assert.equal(config().home.key, undefined); // Nothing counts before the phone has used it.
  const s = await phone.direct(secret, PORT);
  assert.equal(config().home.key, secret.toString('base64url'));
  assert.equal(config().home.phone.name, 'Mein Handy');
  const hello = JSON.parse(await s.event((e) => e.includes('doors')));
  assert.ok(Array.isArray(hello.doors) && hello.vapid === config().home.vapid.publicKey);
  await lib.api('POST', 'pc', { chats: [{ id: CHAT, title: 'Allein', project: 'P', at: 1 }] });
  await lib.api('POST', 'messages', { chat: CHAT, text: 'Ohne Server', cid: 'alone-message-1' });
  const { body } = await s.call('GET', `sync?chat=${CHAT}`);
  assert.equal(body.chats[0].title, 'Allein');
  assert.equal(body.messages[0].text, 'Ohne Server');
  s.socket.destroy();
});

test('what needs a server on the web says so at once', async () => {
  assert.equal(lib.hasCloud(), false);
  const since = Date.now();
  await assert.rejects(lib.cloud('POST', 'pc', { hello: true }), /without a server/);
  assert.ok(Date.now() - since < 100);
  const { bell } = await import('../../skill/text-me/bell.mjs');
  assert.equal(bell(() => {}).on(), false);
});

test('another code brings another phone, and unpairing works', async () => {
  const next = await phone.join(phone.doorstep(PORT), 'Neu', phone.readCode(own.directCode('127.0.0.1')).secret, 2);
  const s = await phone.direct(next, PORT);
  assert.equal((await s.call('GET', 'status')).body.device.name, 'Neu');
  assert.equal(await phone.direct(secret, PORT), null);
  assert.equal((await s.call('POST', 'pair/remove')).status, 200);
  await lib.sleep(600);
  assert.equal(config().home.key, undefined);
  assert.equal(config().home.on, true);
  assert.equal(await phone.direct(next, PORT), null);
});
