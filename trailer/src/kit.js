// Small helpers for a video that is a pure function of time. Everything here counts in beats (114 BPM).
import { ICONS } from './icons.js'

export const BPM = 114
export const BEAT = 60 / BPM
export const W = 1920
export const H = 1080

export const INK = '#141414'
export const SNOW = '#F2F2F2'
export const ORANGE = '#F8804E'
export const DEEP = '#D9582B'
export const GREEN = '#6CBF75'
export const BLUE = '#4A97E8'

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
export const mix = (a, b, k) => a + (b - a) * k
export const outExpo = x => x >= 1 ? 1 : 1 - 2 ** (-10 * x)
export const outCubic = x => 1 - (1 - x) ** 3
export const outQuint = x => 1 - (1 - x) ** 5
export const inCubic = x => x ** 3
export const inExpo = x => x <= 0 ? 0 : 2 ** (10 * x - 10)
export const inOut = x => x < .5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2
export const outBack = (x, s = 1.7) => 1 + (s + 1) * (x - 1) ** 3 + s * (x - 1) ** 2
export const linear = x => x
/** How far b is on its way from a to z, eased. */
export const go = (b, a, z, ease = outExpo) => ease(clamp((b - a) / (z - a)))
/** A spring that swings out after a hit at 0. */
export const ring = (x, speed = 9, fade = 5) => x < 0 ? 0 : Math.sin(x * speed) * Math.exp(-x * fade)
/** A cut that hits: the picture starts a little too big and settles. */
export const punch = (b, at, by = .07) => b < at ? 1 : 1 + by * Math.exp(-(b - at) * 6)
/** 1 on every beat, then falling. */
export const kick = (b, fade = 5) => Math.exp(-(b - Math.floor(b)) * fade)
/** The same number for the same input, between 0 and 1. */
export const rnd = (a, b = 0) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s) }

/** h('div.card', { style }, ...children) */
export function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.')
  const el = document.createElement(name || 'div')
  if (cls.length) el.className = cls.join(' ')
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) { kids.unshift(props); props = null }
  for (const [k, v] of Object.entries(props ?? {})) {
    if (k === 'style') Object.assign(el.style, v)
    else if (k === 'html') el.innerHTML = v
    else el[k] = v
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid)
  return el
}

export const icon = (name, size, color) => h('i.icon', { html: ICONS[name], style: { width: size + 'px', height: size + 'px', color: color ?? '' } })

const last = new WeakMap()
/** Sets styles, but only those that changed. */
export function css(el, styles) {
  let old = last.get(el)
  if (!old) last.set(el, old = {})
  for (const k in styles) if (old[k] !== styles[k]) { old[k] = styles[k]; if (k.startsWith('--')) el.style.setProperty(k, styles[k]); else el.style[k] = styles[k] }
}
export const text = (el, s) => { if (el.textContent !== s) el.textContent = s }
export const move = (x = 0, y = 0, s = 1, r = 0) => `translate(${x.toFixed(3)}px, ${y.toFixed(3)}px) rotate(${r.toFixed(4)}deg) scale(${s.toFixed(5)})`

/** Headline whose lines each rise out of their own slot. Every line is set to the full width, or to one size. */
export class Headline {
  constructor(lines, { x, y, width, size, color = INK, gap = .96, wdth = 125, weight = 900, align = 'left' }) {
    this.lines = lines.map(line => h('div.line', h('span', line)))
    this.el = h('div.headline', { style: { left: x + 'px', top: y + 'px', width: width + 'px', color, textAlign: align, fontVariationSettings: `"wdth" ${wdth}, "wght" ${weight}`, lineHeight: gap } }, this.lines)
    this.width = width
    this.size = size
  }
  /** Needs the fonts, so it runs once they are there. */
  fit() {
    for (const line of this.lines) {
      const span = line.firstChild
      span.style.fontSize = '100px'
      const size = Math.min(this.size ?? 1e9, 100 * this.width / span.getBoundingClientRect().width * (this.el.parentNode ? 1 : 1))
      span.style.fontSize = size + 'px'
      line.size = size
    }
  }
  draw(b, inAt, outAt = 1e9, step = .12) {
    this.lines.forEach((line, i) => {
      const a = go(b, inAt + i * step, inAt + i * step + .55, outExpo), z = go(b, outAt + i * .05, outAt + i * .05 + .3, inCubic)
      css(line.firstChild, { transform: `translateY(${((1 - a) * 112 - z * 112).toFixed(3)}%) skewY(${((1 - a) * 5).toFixed(3)}deg)` })
      css(line, { visibility: a > 0 && z < 1 ? 'visible' : 'hidden' })
    })
  }
}

const NS = 'http://www.w3.org/2000/svg'
const svg = (name, at) => { const el = document.createElementNS(NS, name); for (const k in at) el.setAttribute(k, at[k]); return el }

/** The mascot of the app, taken apart so it can move. Its feet stand on the bottom edge of the element. */
export class Clawd {
  constructor(width, color = ORANGE) {
    this.el = svg('svg', { viewBox: '0 0 880 561', width, height: width * 561 / 880 })
    this.el.classList.add('clawd')
    const rect = (x, y, w, hh, fill = color) => { const r = svg('rect', { x, y, width: w, height: hh, fill, 'shape-rendering': 'geometricPrecision' }); this.el.append(r); return r }
    this.legs = [145, 254, 569, 678].map(x => rect(x, 440, 56, 121))
    this.arms = [rect(0, 253, 100, 89), rect(780, 253, 100, 89)]
    this.body = rect(84, 0, 711, 472)
    this.eyes = [rect(205, 96, 56, 144, '#111'), rect(629, 96, 56, 144, '#111')]
    this.winks = ['M185,104V129L279,173L185,216V243L315,184V162Z', 'M685,104V129L591,173L685,216V243L555,184V162Z'].map(d => { const p = svg('path', { d, fill: '#111' }); this.el.append(p); return p })
    this.width = width
  }
  /** left and right: 'open', 'wink' or 'shut'. walk: phase of the legs. arms: 0 to 1, up. */
  pose({ left = 'open', right = 'open', walk = null, arms = 0, tuck = 0, look = 0 } = {}) {
    [left, right].forEach((eye, i) => {
      const wink = eye === 'wink' ? 'visible' : 'hidden'
      if (this.winks[i].getAttribute('visibility') !== wink) this.winks[i].setAttribute('visibility', wink)
      this.eyes[i].setAttribute('visibility', eye === 'wink' ? 'hidden' : 'visible')
      this.eyes[i].setAttribute('height', eye === 'shut' ? 24 : 144)
      this.eyes[i].setAttribute('y', eye === 'shut' ? 168 : 96)
      this.eyes[i].setAttribute('x', (i ? 629 : 205) + look * 44)
      this.winks[i].setAttribute('transform', `translate(${look * 44} 0)`)
    })
    this.legs.forEach((leg, i) => {
      const up = walk == null ? tuck : Math.max(0, Math.sin(walk * Math.PI * 2 + (i % 2) * Math.PI))
      leg.setAttribute('height', 121 - up * 66)
    })
    this.arms.forEach((arm, i) => arm.setAttribute('y', 253 - (Array.isArray(arms) ? arms[i] : arms) * 190))
  }
}

const FONT = {
  C: '.#####|######|##....|##....|##....|######|.#####',
  L: '##....|##....|##....|##....|##....|######|######',
  A: '.####.|######|##..##|######|######|##..##|##..##',
  U: '##..##|##..##|##..##|##..##|##..##|######|.####.',
  D: '#####.|######|##..##|##..##|##..##|######|#####.',
  E: '######|######|##....|#####.|##....|######|######',
  O: '.####.|######|##..##|##..##|##..##|######|.####.',
  N: '##..##|###.##|######|######|##.###|##..##|##..##',
  T: '######|######|..##..|..##..|..##..|..##..|..##..',
}
/** The cells of a word set in blocks: { x, y, letter }. */
export function blocks(word) {
  const cells = []
  let x = 0
  ;[...word].forEach((c, letter) => {
    const rows = FONT[c].split('|')
    rows.forEach((row, y) => [...row].forEach((s, i) => { if (s === '#') cells.push({ x: x + i, y, letter }) }))
    x += rows[0].length + 1
  })
  return { cells, width: x - 1, height: 7 }
}

export function canvas(width = W, height = H, style = {}) {
  const el = h('canvas', { width, height, style: { position: 'absolute', left: 0, top: 0, ...style } })
  return [el, el.getContext('2d')]
}

const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21].map(v => (v + .5) / 64)
/** Fills cells whose level lies above an ordered dither pattern. level(x, y) gets 0 to 1 across the frame. */
export function dither(g, color, size, level) {
  g.fillStyle = color
  const cols = Math.ceil(W / size), rows = Math.ceil(H / size)
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (level((x + .5) / cols, (y + .5) / rows) > BAYER[(y % 8) * 8 + x % 8]) g.fillRect(x * size, y * size, size, size)
}
