// Beats 0 to 16: the quiet part, the leap, the name.
import { h, css, text, move, go, mix, clamp, rnd, kick, ring, outExpo, outCubic, outQuint, inCubic, inExpo, inOut, outBack, linear, canvas, blocks, dither, Clawd, icon, INK, SNOW, ORANGE, DEEP, W, H } from './kit.js'
import { Pc, Phone, Ask, Busy, Stream, you, did, typed } from './device.js'

const NIGHT = '#0C0C0C'
const caption = words => h('div.caption', { style: { left: '104px', top: '838px', fontSize: '132px', color: SNOW } }, words)
/** Captions of the quiet part: a soft push up, gone with the cut. */
const say = (el, b, at) => { const k = go(b, at, at + .7); css(el, { transform: move(0, (1 - k) * 46), opacity: go(b, at, at + .25, linear).toFixed(3) }) }

export function start() {
  const pc = new Pc(1.9, { chats: ['New chat', 'Dark mode', 'Faster checkout', 'Release notes'], title: 'New chat' })
  const task = 'Build the login page and test it'
  const mine = you(task), busy = new Busy('Working…', 21)
  pc.talk.append(mine, busy.el)
  const words = caption('You start a task.')
  const cam = h('div.cam', pc.el)
  const el = h('div.scene', { style: { background: NIGHT } }, cam, h('div.abs', { style: { left: 0, right: 0, bottom: 0, height: '330px', background: `linear-gradient(transparent, ${NIGHT} 24%)` } }), words)
  return { from: 0, to: 4, el, draw(b) {
    const sent = b >= 2.75
    const k = go(b, 0, 4, linear)
    pc.place(mix(790, 735, k), mix(12, -44, k), { s: mix(1, 1.07, k), ry: mix(-8, -3, k), rx: 4 })
    pc.composer.draw(sent ? '' : typed(task, b, .05, 2.3), { press: Math.max(0, 1 - Math.abs(b - 2.75) * 5) })
    css(mine, { visibility: sent ? 'visible' : 'hidden', transform: move(0, (1 - go(b, 2.75, 3.3)) * 90, mix(.9, 1, go(b, 2.75, 3.2, outBack))) })
    css(busy.el, { visibility: b >= 3 ? 'visible' : 'hidden' }); busy.draw(b); pc.spin(b)
    say(words, b, -.35)
  } }
}

export function leave() {
  const pc = new Pc(.6, { title: 'Login page', chats: ['Login page', 'Dark mode', 'Faster checkout', 'Release notes'] }), ask = new Ask(), clock = h('div.abs', { style: { left: '104px', top: '150px', fontFamily: 'Archivo', fontVariationSettings: '"wdth" 112, "wght" 300', fontSize: '164px', letterSpacing: '-.03em', color: '#8a8a8a' } })
  pc.talk.append(you('Build the login page and test it'), did('Write', 'login.tsx', 84), ask.el)
  const pal = new Clawd(120)
  Object.assign(pal.el.style, { left: '1500px', top: `${174 - 76}px` })
  const words = caption('You leave.')
  const glow = h('div.abs', { style: { left: '620px', top: '-160px', width: '1500px', height: '1200px', background: 'radial-gradient(closest-side, rgba(255,225,205,.24), transparent)' } })
  const cam = h('div.cam', glow, h('div.abs', { style: { left: '1240px', top: '640px', width: '130px', height: '96px', background: '#1d1d1d' } }), h('div.abs', { style: { left: '1130px', top: '730px', width: '350px', height: '16px', background: '#262626' } }), h('div.abs', { style: { left: '720px', top: '746px', width: '1400px', height: '22px', background: '#191919' } }), pc.el, pal.el)
  const el = h('div.scene', { style: { background: NIGHT } }, cam, clock, words)
  return { from: 4, to: 6, el, draw(b) {
    const k = go(b, 4, 6, linear)
    css(cam, { transform: move(0, 0, mix(1.13, 1, go(b, 4, 5.2, outExpo)) - k * .03) })
    pc.place(1305, 412)
    pal.pose({ look: b < 4.9 ? 1 : b < 5.4 ? -1 : 0, left: b > 5.7 ? 'shut' : 'open', right: b > 5.7 ? 'shut' : 'open' })
    css(pal.el, { transform: move(0, -Math.max(0, ring(b - 4.5, 11, 5)) * 40) })
    pc.composer.draw('', { caret: false })
    const pop = go(b, 4.5, 4.9, outBack)
    css(ask.el, { visibility: b >= 4.5 ? 'visible' : 'hidden', transform: `scale(${mix(.8, 1, pop).toFixed(4)})` })
    const min = 2 * 60 + 4 + Math.floor(go(b, 4.1, 5.95, inOut) * 223)
    text(clock, `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')} PM`)
    say(words, b, 3.9)
  } }
}

export function wait() {
  const ask = new Ask()
  Object.assign(ask.el.style, { width: '620px', margin: 0, position: 'absolute', left: '0', top: '0', zoom: 2.05 })
  const card = h('div.abs', { style: { left: '325px', top: '330px', width: '1271px' } }, ask.el)
  const pal = new Clawd(330)
  Object.assign(pal.el.style, { left: '1130px', top: `${330 - 330 * 561 / 880 + 2}px` })
  const zs = [0, 1, 2].map(() => h('div.abs', { style: { left: '1452px', top: '120px', fontFamily: 'Archivo', fontVariationSettings: '"wdth" 125, "wght" 900', color: '#6d6d6d', fontSize: '58px' } }, 'z'))
  const one = caption('It waits.'), two = caption('Until now.')
  const shade = h('div.abs', { style: { inset: 0, background: NIGHT } })
  const cam = h('div.cam', card, zs)
  // The leap at the camera: the body grows until its orange is all there is.
  const el = h('div.scene', { style: { background: NIGHT } }, cam, shade, one, two, pal.el)
  return { from: 6, to: 12, el, draw(b) {
    const slow = go(b, 6, 9.4, linear)
    css(cam, { transform: move(0, -slow * 16, 1 + slow * .035) })
    const min = 223 + Math.floor(go(b, 6.1, 8.9, linear) * 58)
    text(ask.note, `Waiting for you · ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`)
    css(ask.note, { opacity: (.78 + .22 * Math.cos((b - 6) * Math.PI)).toFixed(3) })
    zs.forEach((z, i) => { const p = ((b - 6) * .55 + i / 3) % 1; css(z, { transform: move(p * 90, -p * 120, .5 + p * .8), opacity: b < 9 ? (Math.sin(p * Math.PI) * .9).toFixed(3) : 0 }) })
    say(one, b, 5.9); css(one, { visibility: b < 9 ? 'visible' : 'hidden' })
    say(two, b, 9); css(two, { visibility: b >= 9 && b < 11 ? 'visible' : 'hidden' })
    css(shade, { opacity: go(b, 9.6, 10.6, inOut).toFixed(3) })
    const crouch = go(b, 10, 10.45, outCubic) * (1 - go(b, 10.45, 10.6, linear)), fly = go(b, 10.45, 11.35, inCubic)
    const awake = b >= 9, breathe = awake ? 0 : Math.sin((b - 6) * Math.PI) * .018
    const jolt = awake ? Math.max(0, ring(b - 9, 11, 5)) : 0
    // In the end the eyes sit in the middle of the frame, 1.5 frames of orange around them.
    const s = mix(1, 8, fly), x = mix(0, 960 - 1295, go(b, 10.45, 11.3, inOut)), y = mix(227 - slow * 16 - jolt * 54, 811, fly) - Math.sin(clamp((b - 10.45) / .9) * Math.PI) * 130 - 332 + s * 105
    css(pal.el, { transform: `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${(s * (1 + crouch * .12 - breathe)).toFixed(4)}, ${(s * (1 - crouch * .24 + breathe)).toFixed(4)})` })
    const blink = b >= 11.62 && b < 11.86
    pal.pose({ left: !awake ? 'shut' : 'open', right: !awake ? 'shut' : blink ? 'wink' : 'open', arms: b > 10.45 ? go(b, 10.45, 10.8) : jolt * .6, tuck: b > 10.45 ? 1 : 0, look: awake && b < 10.4 ? (b < 9.6 ? -1 : 0) : 0 })
  } }
}

const CELL = 36, top = blocks('CLAUDE'), low = blocks('CONNECT')
const COLS = Math.ceil(W / CELL), ROWS = H / CELL
const LEFT = Math.round((W / CELL - low.width) / 2 * 2) / 2, UP = 6.5
/** The name in cells, with the place of each in the frame. The upper word is centred over the lower. */
const NAME = [...top.cells.map(c => ({ ...c, x: c.x + LEFT + (low.width - top.width) / 2, y: c.y + UP, row: 0 })), ...low.cells.map(c => ({ ...c, x: c.x + LEFT, y: c.y + UP + 9, letter: c.letter + 6, row: 1 }))]

/** Draws the name. hop(letter) lifts a letter, in cells. */
export function drawName(g, { x = 0, y = 0, cell = CELL, front = ORANGE, side = '#8E3518', depth = .42, hop = () => 0, show = () => true, left = 0 }) {
  const at = c => [x + (c.x - LEFT - (c.row ? 0 : left * (low.width - top.width) / 2)) * cell, y + (c.y - UP - hop(c.letter)) * cell]
  const d = depth * cell
  g.fillStyle = side
  for (const c of NAME) if (show(c)) { const [px, py] = at(c); g.beginPath(); g.moveTo(px, py + cell); g.lineTo(px + d, py + cell + d); g.lineTo(px + cell + d, py + cell + d); g.lineTo(px + cell + d, py + d); g.lineTo(px + cell, py); g.lineTo(px, py); g.fill() }
  g.fillStyle = front
  for (const c of NAME) if (show(c)) { const [px, py] = at(c); g.fillRect(px - .5, py - .5, cell + 1, cell + 1) }
}
export const NAME_WIDTH = low.width

export function drop() {
  const [back, bg] = canvas(), [front, fg] = canvas()
  const phone = new Phone(1.06, { title: 'Login page' })
  const busy = new Busy()
  const answer = new Stream('Done. The login page works and all tests pass.')
  phone.talk.append(you('Build the login page and test it'), did('Read', '6 files'), did('Write', 'login.tsx', 84), did('Edit', 'routes.ts', 9, 2), did('Bash', 'npm test'), answer.el, you('Nice. Now add dark mode'), busy.el)
  phone.composer.draw('', { caret: false }); answer.draw(99)
  const [disc, dg] = canvas()
  const line = h('div.abs', { style: { left: '132px', top: '742px', fontFamily: 'Archivo', fontVariationSettings: '"wdth" 112, "wght" 700', fontSize: '80px', lineHeight: '86px', letterSpacing: '-.015em', whiteSpace: 'nowrap', color: SNOW } }, h('span', { style: { display: 'block' } }, 'Claude Code,'), h('span', { style: { display: 'block' } }, 'in your pocket.'))
  const cam = h('div.cam', back, disc, front, line, phone.el)
  const flash = h('div.abs', { style: { inset: 0, background: '#fff' } })
  const el = h('div.scene', { style: { background: INK } }, cam, flash)
  const shards = []
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) shards.push({ x: x * CELL, y: y * CELL, a: rnd(x, y), c: rnd(y + 50, x), d: rnd(x + 9, y + 7) })
  return { from: 12, to: 16, el, draw(b) {
    const t = b - 12, shake = Math.exp(-t * 3.2) * 34
    css(cam, { transform: move(Math.sin(t * 41) * shake, Math.cos(t * 53) * shake, 1 + Math.exp(-t * 4) * .1) })
    css(flash, { opacity: Math.max(0, .75 - t * 7).toFixed(3), visibility: t < .12 ? 'visible' : 'hidden' })
    bg.clearRect(0, 0, W, H); dither(bg, '#262019', 24, (x, y) => (y - .55) * .95 + .1 * kick(b))
    fg.clearRect(0, 0, W, H)
    const go2 = go(b, 13.75, 14.5, inOut), cell = mix(CELL, 18, go2)
    drawName(fg, { x: mix(LEFT * CELL, 132, go2), y: mix(UP * CELL, 330, go2), cell, left: go2, depth: mix(.62, .4, go2), hop: l => (t < .5 ? 0 : .42 * Math.max(0, Math.sin(clamp((b % 1) * 2.4 - l * .05) * Math.PI))) * (1 - go2) })
    // What was the orange body a moment ago breaks into cells and flies past the camera.
    if (t < 1.5) {
      const k = outCubic(clamp(t / 1.5))
      for (const s of shards) {
        const life = t / (.5 + s.a * .95); if (life >= 1) continue
        const dx = s.x + 18 - W / 2, dy = s.y + 18 - H / 2, out = 1 + k * (1.1 + s.c * 2.4), size = CELL * (1 + k * s.d * 1.6) * (1 - life ** 3) + (t < .03 ? 1 : 0)
        const px = W / 2 + dx * out, py = H / 2 + dy * out + t * t * 260 * s.a
        fg.fillStyle = s.c > .75 ? DEEP : s.c < .1 ? '#FFB08C' : ORANGE
        fg.save(); fg.translate(px, py); fg.rotate(k * (s.d - .5) * 5); fg.fillRect(-size / 2, -size / 2, size, size); fg.restore()
      }
    }
    // A disc of cells behind the phone, so the dark phone stands out.
    dg.clearRect(0, 0, W, H); const size = go(b, 13.95, 14.6, x => outBack(x, 2.2)) * 10.45 + kick(b) * .5
    if (b > 13.95) { dg.fillStyle = ORANGE; for (let y = -14; y <= 14; y++) for (let x = -14; x <= 14; x++) if (Math.hypot(x, y) < size) dg.fillRect(1510 + x * 40 - 20, 540 + y * 40 - 20, 40.5, 40.5) }
    busy.draw(b)
    const inn = go(b, 13.8, 15, outExpo), idle = go(b, 14, 16, linear)
    phone.place(mix(2500, 1510, inn), 540 + ring(b - 14, 6, 3) * 10, { ry: mix(-105, -24, go(b, 13.8, 15.3, outQuint)) + idle * 9, rx: 7, rz: mix(14, 3.5, inn) })
    ;[...line.children].forEach((l, i) => { const k = go(b, 14.25 + i * .25, 14.9 + i * .25); css(l, { transform: move((1 - k) * -90, 0), opacity: go(b, 14.25 + i * .25, 14.5 + i * .25, linear).toFixed(3) }) })
  } }
}
