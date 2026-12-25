// Beats 16 to 44: what the app can do.
import { h, punch, css, text, move, go, mix, clamp, rnd, kick, ring, outExpo, outCubic, inCubic, inOut, outBack, outQuint, linear, canvas, dither, Clawd, Headline, icon, INK, SNOW, ORANGE, DEEP, GREEN, BLUE, W, H } from './kit.js'
import { Phone, Ask, Busy, Steps, Stream, you, did, typed } from './device.js'

export function write() {
  const task = 'Fix the login bug and run the tests'
  const phone = new Phone(2.35, { keys: true })
  const mine = you(task), answer = new Stream("Found it. The session in `session.ts` ends too early. I'm fixing it and running the tests now."), edit = did('Edit', 'session.ts', 12, 3), run = did('Bash', 'npm test'), busy = new Busy()
  phone.talk.append(mine, answer.el, edit, run, busy.el)
  const tap = h('div.tap'); phone.screen.append(tap)
  const one = new Headline(['TEXT', 'IT.'], { x: 96, y: 262, width: 690 }), two = new Headline(['LIVE', 'REPLIES.'], { x: 96, y: 300, width: 690 })
  const [bg, g] = canvas()
  const cam = h('div.cam', phone.el)
  const el = h('div.scene', { style: { background: SNOW } }, bg, cam, one.el, two.el)
  return { from: 16, to: 24, el, headlines: [one, two], draw(b) {
    g.clearRect(0, 0, W, H); dither(g, ORANGE, 30, (x, y) => (x * .75 + y * .55 - .66 + kick(b) * .05) * (b < 20 ? 1 : 1.25))
    const sent = b >= 19, down = go(b, 19, 19.7, inOut)
    css(cam, { transform: move(0, 0, punch(b, 16) * punch(b, 20, .03)) })
    phone.place(mix(1372, 1366, go(b, 16, 24, linear)), mix(mix(900, 158, go(b, 15.9, 16.8)), 108, go(b, 19, 20.2, inOut)) - go(b, 20.5, 24, linear) * 26, { ry: mix(-19, -8, go(b, 15.9, 18)) + go(b, 19, 24, inOut) * 5, rx: mix(16, 5, go(b, 16, 17.4)), rz: mix(6, 1.6, go(b, 16, 17.4)) })
    const now = sent ? '' : typed(task, b, 16.25, 18.6)
    phone.composer.draw(now, { press: Math.max(0, 1 - Math.abs(b - 19) * 5), caret: b % 1 < .6 || b < 19 })
    phone.keys.press(b > 16.25 && b < 18.6 ? task[now.length - 1] : null)
    css(phone.keys.el, { marginBottom: (-down * 216).toFixed(2) + 'px' })
    css(tap, { left: '373px', top: '617px', visibility: b > 18.72 && b < 19.35 ? 'visible' : 'hidden', transform: `scale(${(b < 19 ? mix(1.7, .72, go(b, 18.72, 19, outCubic)) : mix(.72, 1.5, go(b, 19, 19.35))).toFixed(4)})`, opacity: (b < 19 ? go(b, 18.72, 18.9, linear) : 1 - go(b, 19.05, 19.35, linear)).toFixed(3) })
    css(mine, { display: sent ? 'block' : 'none', transform: move(0, (1 - go(b, 19, 19.7)) * 110, mix(.82, 1, go(b, 19, 19.6, outBack))) })
    answer.draw(b < 19.9 ? 0 : (b - 19.9) * 7.6)
    css(edit, { display: b >= 22.25 ? 'flex' : 'none', opacity: go(b, 22.25, 22.5, linear).toFixed(3) })
    css(run, { display: b >= 23 ? 'flex' : 'none', opacity: go(b, 23, 23.25, linear).toFixed(3) })
    css(busy.el, { display: b >= 19.35 ? 'flex' : 'none' }); busy.draw(b)
    one.draw(b, 15.95, 19.72); two.draw(b, 20)
  } }
}

export function steps() {
  const card = new Steps("I'll fix the login bug and test it.", ['Find the bug', 'Fix the session check', 'Add a test', 'Run all tests'])
  const ticks = [25, 26, 27, 27.5]
  Object.assign(card.el.style, { position: 'absolute', zoom: 2.35, width: '412px', left: '0', top: '0' })
  const hold = h('div.abs', { style: { left: '856px', top: '272px', width: '968px', height: '600px', transformOrigin: '50% 50%' } }, card.el)
  const words = new Headline(['WATCH', 'EVERY', 'STEP.'], { x: 96, y: 288, width: 660 })
  const [bg, g] = canvas(), [fx, f] = canvas()
  const el = h('div.scene', { style: { background: ORANGE } }, bg, h('div.cam', hold, fx), words.el)
  const cam = el.children[1]
  return { from: 24, to: 28, el, headlines: [words], draw(b) {
    g.clearRect(0, 0, W, H); dither(g, DEEP, 30, (x, y) => (1 - y) * .7 - .22 + x * .1 + kick(b) * .06)
    card.draw(b, 24.2, ticks)
    css(cam, { transform: move(0, 0, punch(b, 24)) })
    const hit = ticks.reduce((sum, t) => sum + (b >= t ? Math.exp(-(b - t) * 7) : 0), 0)
    const inn = go(b, 23.95, 24.7)
    css(hold, { transform: `perspective(1900px) translateY(${((1 - inn) * 620 - hit * 10).toFixed(2)}px) rotateY(${mix(-13, -5, go(b, 24, 28, linear)).toFixed(3)}deg) rotateX(${(mix(24, 5, inn) + hit * 2.4).toFixed(3)}deg) scale(${(1 + hit * .028).toFixed(4)})` })
    f.clearRect(0, 0, W, H)
    ticks.forEach((t, i) => { const p = (b - t) / .8; if (p < 0 || p > 1) return
      const dot = card.rows[i].tick.getBoundingClientRect()
      for (let n = 0; n < 16; n++) { const a = rnd(n, i) * Math.PI * 2, d = outCubic(p) * (70 + rnd(i, n) * 190), s = 24 * (1 - p) * (.5 + rnd(n + 3, i)); f.fillStyle = n % 3 ? SNOW : GREEN; f.fillRect(dot.x + dot.width / 2 + Math.cos(a) * d - s / 2, dot.y + dot.height / 2 + Math.sin(a) * d - s / 2, s, s) } })
    words.draw(b, 23.95)
  } }
}

export function decide() {
  const phone = new Phone(2.35, { chat: false })
  const yes = h('span', 'Allow'), no = h('span', 'Deny')
  const face = new Clawd(18); Object.assign(face.el.style, { left: '4px', top: '7px' })
  const note = h('div.note', h('div.from', h('span.logo', face.el), 'Claude Connect · now'), h('h4', 'Allow Bash?'), h('p', 'Run the tests: ', h('code', 'npm test')), h('div.acts', no, yes))
  const wall = canvas(411, 890, { width: '411px', height: '890px' })
  const w = wall[1]; w.fillStyle = '#3B82D6'; w.fillRect(0, 0, 411, 890)
  for (let y = 0; y < 75; y++) for (let x = 0; x < 35; x++) if ((y / 75) * 1.25 - .3 > ((x * 7 + y * 13) % 16) / 16 * .9 + rnd(x, y) * .12) { w.fillStyle = '#2C67B4'; w.fillRect(x * 12, y * 12, 12, 12) }
  const tap = h('div.tap')
  phone.screen.append(h('div.wall', wall[0]), h('div', { style: { position: 'relative' } }, h('div.status', h('span', '6:47'), h('span'))), h('div.clock', '6:47'), note, tap)
  const one = new Headline(['IT', 'ASKS.'], { x: 96, y: 262, width: 690, color: SNOW, size: 330 }), two = new Headline(['YOU', 'DECIDE.'], { x: 96, y: 262, width: 690, color: SNOW })
  const [bg, g] = canvas(), [flood, f] = canvas()
  const cam = h('div.cam', bg, phone.el)

  // Back at the PC, framed like the waiting card of the start.
  const ask = new Ask(); Object.assign(ask.el.style, { width: '620px', margin: 0, position: 'absolute', left: 0, top: 0, zoom: 2.05 })
  ask.note.style.color = GREEN
  const card = h('div.abs', { style: { left: '325px', top: '330px', width: '1271px' } }, ask.el)
  const pal = new Clawd(330); Object.assign(pal.el.style, { left: '1130px', top: `${332 - 330 * 561 / 880}px` })
  const line = h('div.caption', { style: { left: '104px', top: '838px', fontSize: '132px', color: INK } }, 'It keeps going.')
  const home = h('div.cam', card, pal.el, line)
  const el = h('div.scene', { style: { background: INK } }, cam, one.el, two.el, flood, home)
  const HIT = 33.25
  return { from: 28, to: 36, el, headlines: [one, two], draw(b) {
    g.clearRect(0, 0, W, H); dither(g, '#3a2015', 30, (x, y) => x * .9 - .35 + kick(b) * .08)
    const buzz = b > 28.5 && b < 29.2 ? Math.sin(b * 90) * 7 * (1 - (b - 28.5) / .7) : 0
    css(cam, { transform: move(0, 0, punch(b, 28) * punch(b, 32, .035)) })
    phone.place(1392 + buzz - go(b, 28, 34, linear) * 24, mix(1900, 1196, go(b, 27.95, 28.7)), { ry: mix(-24, -8, go(b, 28, 30)) + go(b, 30, 34, linear) * 5, rx: mix(20, 7, go(b, 28, 29.4)), rz: 1.6 + buzz * .12 })
    const fall = go(b, 28.5, 29.1, x => outBack(x, 1.5))
    css(note, { transform: move(0, (1 - fall) * -300, mix(.9, 1, fall)) })
    const down = Math.max(0, 1 - Math.abs(b - HIT) * 5)
    css(yes, { background: b >= HIT ? GREEN : '#4a4a4e', color: b >= HIT ? INK : '#fff', transform: `scale(${(1 - down * .08).toFixed(4)})` })
    css(tap, { left: '297px', top: '184px', visibility: b > 32.7 && b < 33.7 ? 'visible' : 'hidden', transform: `scale(${(b < HIT ? mix(1.9, .72, go(b, 32.7, HIT, inOut)) : 1).toFixed(4)})`, opacity: (b < HIT ? go(b, 32.7, 32.95, linear) : 1 - go(b, HIT, HIT + .3, linear)).toFixed(3) })
    // The green grows out of the button, cell by cell.
    f.clearRect(0, 0, W, H)
    const grow = go(b, HIT, HIT + .7, inCubic) * 2150
    if (b >= HIT) { f.fillStyle = GREEN; for (let y = 0; y < 27; y++) for (let x = 0; x < 48; x++) if (Math.hypot(x * 40 + 20 - 1570, y * 40 + 20 - 610) * (.82 + rnd(x, y) * .3) < grow) f.fillRect(x * 40, y * 40, 40.5, 40.5) }
    const there = b >= 34
    css(home, { visibility: there ? 'visible' : 'hidden', transform: move(0, 0, there ? punch(b, 34, .09) : 1) })
    one.draw(b, 27.95, 31.72); two.draw(b, 32)
    css(two.el, { visibility: there ? 'hidden' : '' })
    if (there) {
      text(ask.note, 'Allowed from your phone')
      text(ask.el.querySelector('pre'), b < 35 ? 'npm test' : 'npm test    42 passed')
      const hop = Math.abs(Math.sin((b - 34) * Math.PI)), land = Math.exp(-((b - 34) % 1) * 9)
      css(pal.el, { transform: `translateY(${(-hop * 104).toFixed(2)}px) scale(${(1 + land * .1).toFixed(4)}, ${(1 - land * .16).toFixed(4)})` })
      pal.pose({ right: b % 1 < .5 ? 'wink' : 'open', arms: hop, tuck: hop > .15 ? 1 : 0 })
      css(line, { transform: move(0, (1 - go(b, 34, 34.6)) * 60) })
    }
  } }
}

export function agents() {
  const TEAM = [['Explore', ['Reading auth.ts', 'Reading session.ts', 'Found 3 spots', 'Done'], 11], ['Tests', ['Writing login.test.ts', 'Running npm test', '38 of 42 passed', '42 of 42 passed'], 24], ['Review', ['Reading the diff', 'Checking edge cases', 'One small note', 'Done'], 7]]
  const cards = TEAM.map(([name, lines, at], i) => {
    const pal = new Clawd(284), title = h('b', name), what = h('span'), time = h('span'), spin = h('i.spin', { style: { width: '19px', height: '19px', display: 'block' } })
    const box = h('div', { style: { position: 'absolute', left: 0, top: 0, width: '258px', zoom: 2.08, background: '#1F1F1F', borderRadius: '18px', padding: '15px 17px', color: '#F0F0F0' } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '9px', fontSize: '18px' } }, spin, h('span', { style: { flex: 1, fontWeight: 650 } }, title), h('span', { style: { color: '#9C9C9C', fontSize: '15px' } }, time)), h('div', { style: { fontSize: '16.5px', marginTop: '9px', color: '#cfcfcf', whiteSpace: 'nowrap' } }, what))
    const hold = h('div.abs', { style: { left: `${96 + i * 596}px`, top: '716px', width: '537px', height: '200px', transformOrigin: '50% 0' } }, box, pal.el)
    Object.assign(pal.el.style, { left: '126px', top: `${-284 * 561 / 880 + 1}px` })
    return { pal, what, time, spin, hold, lines, at, i }
  })
  const words = new Headline(['SUBAGENTS,', 'LIVE.'], { x: 96, y: 74, width: 1290, size: 236 })
  const [bg, g] = canvas(), cam = h('div.cam', cards.map(c => c.hold))
  const el = h('div.scene', { style: { background: BLUE } }, bg, cam, words.el)
  return { from: 36, to: 40, el, headlines: [words], draw(b) {
    g.clearRect(0, 0, W, H); dither(g, '#2F78C4', 30, (x, y) => y * 1.15 - .52 + kick(b) * .07)
    css(cam, { transform: move(0, 0, punch(b, 36)) })
    for (const c of cards) {
      // All three start as one, in the middle.
      const out = go(b, 36.5, 37.1, x => outBack(x, 1.3)), mid = c.i === 1 || b >= 36.5
      const step = clamp(Math.floor(b - 36.5 - c.i * .16), 0, 3)
      text(c.what, c.lines[step]); text(c.time, `${c.at + Math.floor((b - 36) * 1.2)} s`)
      css(c.hold, { visibility: mid ? 'visible' : 'hidden', transform: move((1 - out) * (1 - c.i) * 596, (1 - go(b, 35.95, 36.5)) * 460), zIndex: c.i === 1 ? 2 : 1 })
      css(c.spin, { transform: `rotate(${(b * 200 % 360).toFixed(1)}deg)`, borderColor: step === 3 ? GREEN : '#4a4a4a', borderTopColor: step === 3 ? GREEN : '#F0F0F0' })
      const p = b * 1 + c.i / 3, hop = Math.max(0, Math.sin(p * Math.PI * 2)) * 40, land = Math.max(0, -Math.sin(p * Math.PI * 2)) * .08
      css(c.pal.el, { transform: `translateY(${(-hop).toFixed(2)}px) scale(${(1 + land).toFixed(4)}, ${(1 - land).toFixed(4)})` })
      c.pal.pose({ walk: b * 2 + c.i / 3, look: [-1, 0, 1][(Math.floor(b * 2) + c.i) % 3] * .7, right: step === 3 ? 'wink' : 'open', arms: step === 3 ? hop / 40 : 0 })
    }
    words.draw(b, 35.95)
  } }
}

/** Four cards, one per beat. */
export function quick() {
  const CARDS = [
    { words: ['ANY', 'MODEL.'], back: ORANGE, ink: INK, chips: ['Opus', 'Sonnet', 'Haiku'], pic: 'star' },
    { words: ['ANY', 'MODE.'], back: INK, ink: SNOW, chips: ['Manual', 'Accept edits', 'Plan', 'Auto'], pics: ['hand', 'edit', 'plan', 'auto'] },
    { words: ['ANY', 'FOLDER.'], back: SNOW, ink: INK, chips: ['shop-app', 'website', 'game', 'notes'], pic: 'folder' },
    { words: ['EVERY', 'COMMIT.'], back: ORANGE, ink: INK, chips: ['Fix session', 'Dark mode'], pic: 'commit', sums: ['+12', '+148'] },
  ].map((c, i) => {
    const words = new Headline(c.words, { x: 90, y: 96, width: 1740, size: 330, color: c.ink })
    const chips = c.chips.map((name, n) => h('span.chip', { style: { fontSize: '66px', fontWeight: 620, background: '#1F1F1F', color: '#F0F0F0', border: c.back === INK ? '2px solid #4a4a4a' : '2px solid #1F1F1F' } }, icon(c.pics?.[n] ?? c.pic, 58, '#D97757'), name, c.sums ? h('span', { style: { color: GREEN } }, c.sums[n]) : null))
    const row = h('div.abs', { style: { left: '96px', top: '836px', display: 'flex', gap: '26px' } }, chips)
    const cam = h('div.cam', words.el, row)
    return { ...c, words, chips, cam, el: h('div.scene', { style: { background: c.back } }, cam), at: 40 + i }
  })
  const el = h('div.scene', CARDS.map(c => c.el))
  return { from: 40, to: 44, el, headlines: CARDS.map(c => c.words), draw(b) {
    for (const c of CARDS) {
      const on = b >= c.at && b < c.at + 1; css(c.el, { visibility: on ? 'visible' : 'hidden' }); if (!on) { c.words.lines.forEach(l => css(l, { visibility: 'hidden' })); continue }
      const t = b - c.at
      css(c.cam, { transform: move(0, 0, punch(t, 0, .1) + t * .02) })
      c.words.draw(t, -.12, 1e9, .06)
      const pick = Math.min(c.chips.length - 1, Math.floor(t * c.chips.length * 1.02))
      c.chips.forEach((chip, n) => { const k = go(t, -.02 + n * .05, .4 + n * .05); css(chip, { transform: move(0, (1 - k) * 260 - (n === pick ? 12 : 0), n === pick ? 1.05 : 1), background: n === pick ? '#C6613F' : '#1F1F1F', '--p': n === pick ? 1 : 0 }); css(chip.firstChild, { color: n === pick ? '#fff' : '#D97757' }); if (c.sums) css(chip.lastChild, { color: n === pick ? '#fff' : GREEN }) })
    }
  } }
}
