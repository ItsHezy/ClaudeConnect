// The part of the PC browser that runs without Windows: what the phone may ask for, and what an address is.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressOf, describeUse, TOOLS } from '../../skill/text-me/browser.mjs';
import * as steps from '../../skill/text-me/steps.mjs';

test('an address stays one, everything else is looked up', () => {
  const same = ['https://example.com/a?b=c#d', 'http://localhost:3000/', 'file:///C:/x.html', 'about:blank'];
  for (const url of same) assert.equal(addressOf(url), url);
  assert.equal(addressOf(' example.com '), 'https://example.com');
  assert.equal(addressOf('müller.de/über-uns'), 'https://müller.de/über-uns');
  assert.equal(addressOf('localhost:8790/zwei.html'), 'http://localhost:8790/zwei.html');
  assert.equal(addressOf('192.168.0.1'), 'http://192.168.0.1');
  for (const words of ['wetter berlin', 'was ist node.js?', 'claude', 'javascript:alert(1)', 'mail@example.com']) {
    assert.equal(addressOf(words), `https://www.google.com/search?q=${encodeURIComponent(words)}`);
  }
});

test('Claude gets the tools, and wrong calls come back as errors it can read', async () => {
  const { result } = await steps.reply({ id: 1, method: 'tools/list' });
  assert.deepEqual(result.tools.map((t) => t.name), ['update_plan', ...TOOLS.map((t) => t.name)]);
  assert.equal((await steps.reply({ id: 2, method: 'tools/call', params: { name: 'update_plan', arguments: {} } })).result.content[0].text, 'Shown.');
  assert.equal(describeUse({ action: 'open', url: 'example.com' }), 'https://example.com öffnen');
  assert.equal(describeUse({ action: 'type', text: 'Hallo' }), 'Text eingeben: Hallo');
});
