// Beats 44 to 58: from the PC to the couch, and the end card.
import { h, punch, css, move, go, mix, clamp, rnd, kick, ring, outExpo, outCubic, inCubic, inOut, outBack, linear, canvas, dither, Clawd, Headline, INK, SNOW, ORANGE, DEEP, BLUE, W, H } from './kit.js'
import { Pc, Phone, Stream, Busy, you, did } from './device.js'
import { drawName, NAME_WIDTH } from './intro.js'

const P = 20
/** The couch in cells of 20 px, drawn from its left end and the floor up. */
function couch(g, x, floor, sink) {
  const box = (c, l, t, w, hh) => { g.fillStyle = c; g.fillRect(x + l * P, floor - t * P, w * P + .4, hh * P + .4) }
  box('#1d4f86', 3, 1, 3, 1); box('#1d4f86', 38, 1, 3, 1)
  box('#3B82D6', 3, 19, 38, 18); box('#5AA2EE', 4, 20, 36, 1); box('#5AA2EE', 3, 19, 38, 1)
  box('#2F6FBA', 21.5, 18, 1, 8)
  box('#5AA2EE', 5, 10 - sink, 16.5, 5); box('#5AA2EE', 22.5, 10, 16.5, 5); box('#2F6FBA', 5, 5, 34, 4)
  box('#4A97E8', 0, 13, 5, 12); box('#6DB0F5', 0, 13, 5, 1); box('#4A97E8', 39, 13, 5, 12); box('#6DB0F5', 39, 13, 5, 1)
}

export function couchScene() {
  const FLOOR = 985
  const pc = new Pc(.47, { title: 'Dark mode', chats: ['Dark mode', 'Login page', 'Faster checkout', 'Release notes'] }), phone = new Phone(.66, { title: 'Dark mode' })
  const first = () => [you('Add dark mode to the app'), did('Read', '9 files'), did('Edit', 'theme.css', 64, 8), did('Edit', 'App.tsx', 12, 3)]
  const a = new Busy(), z = new Stream('Dark mode is in. All 42 tests pass.'), more = you('Love it. Ship it!')
  pc.talk.append(...first(), a.el); phone.talk.append(...first(), z.el, more)
  pc.composer.draw('', { caret: false }); phone.composer.draw('', { caret: false })
  const one = new Headline(['START ON YOUR PC.'], { x: 96, y: 62, width: 1728 }), two = new Headline(['FINISH ON THE COUCH.'], { x: 96, y: 62, width: 1728 })
  const [bg, g] = canvas(), [fx, f] = canvas()
  const pal = new Clawd(216)
  Object.assign(pal.el.style, { left: 0, top: 0 })
  const cam = h('div.cam', bg, pc.el, pal.el, phone.el, fx)
  const el = h('div.scene', { style: { background: SNOW } }, cam, one.el, two.el)
  const JUMP = 47.4, LAND = 48.5, ph = 216 * 561 / 880
  // Feet of the mascot: on the screen, then on the seat.
  const from = [560, 408], to = [1262, 785]
  const path = k => [mix(from[0], to[0], k), mix(from[1], to[1], k) - Math.sin(k * Math.PI) * 170 * (1 - k * .4)]
  return { from: 44, to: 52, el, headlines: [one, two], draw(b) {
    const sink = b < LAND ? 0 : clamp(ring(b - LAND, 8, 3.4) * 2.4 + .7 * go(b, LAND, LAND + .3), -1, 3)
    g.clearRect(0, 0, W, H)
    dither(g, '#CFCFCF', 30, (x, y) => (y - .5) * .8 + kick(b) * .06)
    g.fillStyle = INK; g.fillRect(-60, FLOOR, W + 120, 200)
    g.fillRect(120, 782, 790, 26); g.fillRect(160, 800, 26, 190); g.fillRect(844, 800, 26, 190); g.fillRect(455, 700, 110, 90); g.fillRect(390, 762, 240, 22)
    const slide = go(b, 45.4, 46.2)
    couch(g, mix(2000, 976, slide), FLOOR, sink)
    css(cam, { transform: move(0, 0, punch(b, 44) * punch(b, 48.5, .025)) })
    pc.place(510, mix(1300, 594, go(b, 43.95, 44.6))); pc.spin(b); a.draw(b)
    const k = clamp((b - JUMP) / (LAND - JUMP)), [x, y] = path(k)
    const rise = (1 - go(b, 43.95, 44.6)) * 726
    const bob = b < JUMP - .4 ? Math.abs(Math.sin(b * Math.PI)) * 26 : 0, ready = go(b, JUMP - .4, JUMP - .05, outCubic) * (b < JUMP ? 1 : 0), flat = b >= LAND ? Math.exp(-(b - LAND) * 5) * .3 : 0
    css(pal.el, { transform: `translate(${(x - 108).toFixed(2)}px, ${(y - ph - bob + rise + (b >= LAND ? sink * P : 0)).toFixed(2)}px) rotate(${(b > JUMP && b < LAND ? k * 360 : 0).toFixed(2)}deg) scale(${(1 + ready * .14 + flat).toFixed(4)}, ${(1 - ready * .26 - flat).toFixed(4)})`, transformOrigin: b > JUMP && b < LAND ? '50% 50%' : '50% 100%' })
    pal.pose({ look: b < JUMP ? (b < 46 ? 0 : 1) : b > 49.4 ? .9 : 0, tuck: b > JUMP ? 1 : bob > 8 ? 1 : 0, arms: b > JUMP && b < 49 ? 1 : b > 50.5 ? Math.abs(Math.sin(b * Math.PI)) : 0, right: b > 49 && b < 49.5 || b > 51 ? 'wink' : 'open' })
    // The chat travels along, as a trail of cells.
    f.clearRect(0, 0, W, H)
    if (b > JUMP) for (let n = 0; n < 46; n++) {
      const at = n / 46, age = b - (JUMP + at * (LAND - JUMP)); if (age < 0 || age > 1.1) continue
      const [tx, ty] = path(at), s = 34 * (1 - age / 1.1) * (.45 + rnd(n) * .7)
      f.fillStyle = n % 4 ? ORANGE : DEEP; f.fillRect(tx + (rnd(n, 2) - .5) * 90 - s / 2, ty - ph / 2 + (rnd(n, 5) - .5) * 80 + age * 60 - s / 2, s, s)
    }
    const up = go(b, 48.5, 49.2, x => outBack(x, 1.6))
    phone.place(1615, mix(1420, 566, up), { rz: mix(26, 5, up) + Math.sin(b * Math.PI / 2) * .8, ry: -8, s: mix(.6, 1, up) })
    css(phone.el, { visibility: b >= 48.5 ? 'visible' : 'hidden' })
    z.draw((b - 49.2) * 7.5)
    css(more, { display: b >= 50.5 ? 'block' : 'none', transform: move(0, (1 - go(b, 50.5, 51)) * 60, mix(.8, 1, go(b, 50.5, 50.95, outBack))) })
    one.draw(b, 43.95, 47.75); two.draw(b, 48)
  } }
}

export function end() {
  const [back, bg] = canvas(), [front, fg] = canvas()
  const pal = new Clawd(212); Object.assign(pal.el.style, { left: '1258px', top: 0 })
  const middle = (size, y, color, weight, words) => h('div.abs', { style: { left: 0, right: 0, top: y + 'px', textAlign: 'center', fontFamily: 'Archivo', fontVariationSettings: `"wdth" 112, "wght" ${weight}`, fontSize: size + 'px', letterSpacing: '-.012em', color } }, words)
  const line = middle(82, 762, SNOW, 700, 'Claude Code, in your pocket.')
  const small = middle(36, 898, '#B9B9B9', 500, 'Android app. Runs through your own PC.'), note = middle(36, 950, '#8D8D8D', 450, 'Unofficial fan project, not made by Anthropic.')
  const cam = h('div.cam', back, front, pal.el, line, small, note)
  const black = h('div.abs', { style: { inset: 0, background: '#0C0C0C' } })
  const el = h('div.scene', { style: { background: INK } }, cam, black)
  const CELL = 29, X = (W - NAME_WIDTH * CELL) / 2, Y = 238
  const bits = Array.from({ length: 90 }, (_, n) => ({ a: rnd(n) * Math.PI * 2, v: .4 + rnd(n, 2) * .9, s: 14 + rnd(n, 3) * 30, r: rnd(n, 4) }))
  return { from: 52, to: 58, el, draw(b) {
    const t = b - 52, shake = Math.exp(-t * 3.4) * 26
    css(cam, { transform: move(Math.sin(t * 41) * shake, Math.cos(t * 53) * shake, 1 + Math.exp(-t * 5) * .22 + t * .004) })
    bg.clearRect(0, 0, W, H); dither(bg, '#2b211b', 24, (x, y) => (y - .5) * .9 + .1 * kick(b) * (b < 56 ? 1 : 0))
    fg.clearRect(0, 0, W, H)
    const p = outExpo(clamp(t / 1.6))
    if (t < 1.6) for (const c of bits) { const d = 180 + p * 1150 * c.v, s = c.s * (1 - (t / 1.6) ** 2); fg.fillStyle = c.r > .7 ? DEEP : ORANGE; fg.fillRect(W / 2 + Math.cos(c.a) * d * 1.25 - s / 2, 470 + Math.sin(c.a) * d * .75 - s / 2, s, s) }
    const land = b - 52.75
    drawName(fg, { x: X, y: Y, cell: CELL, depth: .5, front: SNOW, side: '#6b6b6b', hop: l => land > 0 ? -ring(land - Math.abs(l - 4.5) * .035, 12, 5) * (l < 6 ? .55 : .3) : 0 })
    const fall = go(b, 52.25, 52.75, inCubic), hop = land > 1.2 && land < 1.7 ? Math.sin((land - 1.2) / .5 * Math.PI) * 70 : 0, flat = land > 0 ? Math.exp(-land * 7) * .3 : 0
    css(pal.el, { transform: `translateY(${(mix(-420, Y - 212 * 561 / 880 + 1, fall) - hop).toFixed(2)}px) scale(${(1 + flat).toFixed(4)}, ${(1 - flat).toFixed(4)})`, transformOrigin: '50% 100%' })
    pal.pose({ arms: fall < 1 ? 1 : hop / 70, tuck: fall < 1 || hop > 6 ? 1 : 0, right: b > 54.45 && b < 55.6 ? 'wink' : 'open', look: b > 55.6 ? 0 : 0 })
    ;[[line, 53], [small, 54], [note, 54.25]].forEach(([e, at]) => { const k = go(b, at, at + .7); css(e, { transform: move(0, (1 - k) * 50), opacity: go(b, at, at + .3, linear).toFixed(3) }) })
    css(black, { opacity: go(b, 57.2, 57.95, linear).toFixed(3) })
  } }
}
