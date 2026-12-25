import { BEAT, H, W, css, canvas, dither, clamp } from './kit.js'
import * as intro from './intro.js'
import * as show from './show.js'
import * as outro from './outro.js'

const scenes = [intro.start(), intro.leave(), intro.wait(), intro.drop(), ...Object.values(show).map(make => make()), ...Object.values(outro).map(make => make())].sort((a, b) => a.from - b.from)
export const END = scenes.at(-1).to
const stage = document.getElementById('stage')
stage.append(...scenes.map(s => s.el))

/** Shows the frame at this second. */
function seek(second) {
  const b = second / BEAT
  for (const s of scenes) {
    const on = b >= s.from && b < s.to || s === scenes.at(-1) && b >= s.to
    css(s.el, { display: on ? 'block' : 'none' })
    if (on) s.draw(b)
  }
}

await Promise.all(['900 20px Archivo', '400 20px Inter', '650 20px Inter', '400 20px ClaudeSerif'].map(f => document.fonts.load(f)))
await document.fonts.ready
for (const s of scenes) for (const headline of s.headlines ?? []) headline.fit()
seek(0)
Object.assign(window, { seek, BEAT, LENGTH: END * BEAT, ready: true })

// Opened by hand: ?play runs it, #12.5 shows one beat.
if (location.search === '?play') { const from = performance.now(); (function tick() { seek((performance.now() - from) / 1000 % (END * BEAT)); requestAnimationFrame(tick) })() }
else if (location.hash) seek(+location.hash.slice(1) * BEAT)
