// Hears at once when the phone has something for this PC, instead of asking every few seconds. The server hands out a key that can only
// listen (server/lib/bell.js). Without it everything still works, just slower.
import { cloud, hasCloud, note, sleep } from './lib.mjs';

const ASLEEP = 30_000; // A timer that comes this late means that the PC slept. Its line is gone then, even if it does not know yet.
const LONGEST = 15_000; // Between two tries to get the line back.

/**
 * Calls `onRing` when there is something new, and `onWord` with what comes along that cannot wait for a look.
 * `on()`: whether it can be relied on. `again(why)`: start over at once. `doubt(ms)`: heard nothing for that long, so ask for an echo.
 * `prove(since)`: the server has called out an echo after `since`. If it does not arrive, the line is dead. `lost()`: how often that happened.
 */
export function bell(onRing, { patience = 4000, onWord = () => {} } = {}) {
  if (!hasCloud()) return { on: () => false, again() {}, doubt: () => false, async prove() {}, lost: () => [] };
  let on = false;
  let line = null;
  let heardAt = 0;
  let upAt = 0;
  let pause = 0;
  let hurry = () => {};
  let downSince = 0;
  const lost = []; // When, for how long and why, newest last.

  const again = (why) => {
    if (why && on) note(`Leitung neu: ${why}`);
    pause = 0;
    line?.abort();
    hurry();
  };

  let tick = Date.now();
  setInterval(() => {
    const late = Date.now() - tick - 5000;
    tick = Date.now();
    if (late > ASLEEP) again(`PC war ${Math.round(late / 1000)} s weg`);
  }, 5000).unref();

  (async () => {
    for (;;) {
      line = new AbortController();
      let why = 'Ende';
      try {
        const { bell: at } = await cloud('POST', 'pc', { bell: true }, 1);
        if (!at) {
          pause = 10 * 60_000;
          continue;
        }
        const late = setTimeout(() => line.abort(), 10_000);
        const res = await fetch(at.url, { method: 'POST', headers: { authorization: `Bearer ${at.token}`, accept: 'text/event-stream' }, signal: line.signal })
          .finally(() => clearTimeout(late));
        if (!res.ok) throw new Error(`no bell: ${res.status}`);
        let rest = ''; // A line can arrive in two pieces.
        for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
          heardAt = Date.now();
          const lines = (rest + chunk).split('\n');
          rest = lines.pop();
          if (lines.some((l) => l.startsWith('data: subscribe,'))) {
            on = true;
            upAt = Date.now();
            if (downSince) {
              const ms = Date.now() - downSince;
              lost.push({ at: downSince, ms });
              lost.splice(0, lost.length - 50);
              note(`Leitung wieder da nach ${ms} ms`);
              downSince = 0;
            }
          }
          for (const l of lines) {
            // data: message,<channel>,<text>
            const text = l.startsWith('data: message,') ? l.slice(14).replace(/^[^,]*,/, '').trim() : '';
            if (text.startsWith('{')) {
              try {
                onWord(JSON.parse(text));
              } catch {}
            } else if (l.startsWith('data: ') && text !== 'echo') onRing(); // Also right after connecting: something may have come before.
          }
        }
      } catch (error) {
        why = error?.cause?.code || error?.message || String(error);
      } finally {
        if (on) {
          downSince = Date.now();
          note(`Leitung weg: ${why}`);
          // The first try comes at once, because most of the time only this one connection is gone. Not when that happens over and over.
          if (Date.now() - upAt > 5000) pause = 0;
        }
        on = false;
        if (pause) await new Promise((done) => {
          const late = setTimeout(done, pause);
          hurry = () => (clearTimeout(late), done());
        });
        hurry = () => {};
        pause = Math.min(Math.max(pause * 2, 500), LONGEST);
      }
    }
  })();

  return {
    on: () => on,
    again,
    doubt: (ms) => on && Date.now() - heardAt > ms,
    async prove(since) {
      const mine = line;
      await sleep(patience);
      if (on && line === mine && heardAt < since) again('kein Echo');
    },
    lost: () => lost,
  };
}
