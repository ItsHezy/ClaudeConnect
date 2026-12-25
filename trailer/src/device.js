// The app and the PC window, set in English for the video.
import { h, icon, css, text, clamp, outBack, outExpo, go, Clawd } from './kit.js'

const bars = () => h('div.bars', { html: '<svg width="17" height="13" viewBox="0 0 17 13"><path d="M8.5 13L0 3.6A12.4 12.4 0 0 1 17 3.6Z" fill="#fff"/></svg><svg width="13" height="13" viewBox="0 0 13 13"><path d="M13 0V13H0Z" fill="#fff"/></svg><svg width="9" height="14" viewBox="0 0 9 14"><rect y="1.6" width="9" height="12.4" rx="1.6" fill="#fff"/><rect x="2.6" width="3.8" height="3" fill="#fff"/></svg>' })
export const status = (time = '6:42') => h('div.status', h('span', time), bars())

export class Composer {
  constructor(hint = 'Reply or give a new task', mode = 'Manual') {
    this.field = h('div.field'); this.caret = h('span.caret'); this.words = h('span'); this.field.append(this.words, this.caret)
    this.send = h('span.send', icon('send', 21))
    this.hint = hint
    this.el = h('div.composer', this.field, h('div.row', icon('plus', 22), h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, icon('hand', 17), mode), h('span', { style: { flex: 1 } }), h('span', 'Opus · High'), this.send))
  }
  draw(value, { caret = true, press = 0 } = {}) {
    text(this.words, value || this.hint)
    this.field.classList.toggle('hint', !value)
    css(this.caret, { visibility: caret ? 'visible' : 'hidden' })
    css(this.send, { background: value ? '#C6613F' : '#3B3B3B', color: value ? '#fff' : '#9C9C9C', transform: `scale(${1 - press * .16})` })
  }
}

export class Keys {
  constructor() {
    this.map = {}
    const key = (c, cls = '') => { const u = h('u' + cls, c); this.map[c] = u; return u }
    this.el = h('div.keys',
      h('div', [...'qwertyuiop'].map(c => key(c))), h('div', [...'asdfghjkl'].map(c => key(c))),
      h('div', key('⇧', '.wide'), [...'zxcvbnm'].map(c => key(c)), key('⌫', '.wide')),
      h('div', key('?123', '.wide'), key(','), key(' ', '.space'), key('.'), key('↵', '.wide')))
  }
  press(c) { for (const k in this.map) this.map[k].classList.toggle('on', k === (c ?? '').toLowerCase()) }
}

export class Phone {
  /** zoom sets how many pixels one dp gets. Text stays sharp, because it is laid out at that size. */
  constructor(zoom, { title = 'Login bug', where = 'shop-app · main', keys = false, chat = true, time } = {}) {
    this.zoom = zoom
    this.screen = h('div.screen')
    this.talk = h('div.talk')
    this.composer = new Composer()
    this.keys = new Keys()
    if (chat) {
      this.screen.append(status(time), h('div.head', icon('menu', 24), h('div.grow', h('b', title), h('small', where)), icon('panel', 23, '#cfcfcf')), this.talk, this.composer.el)
      if (keys) this.screen.append(this.keys.el)
      this.screen.append(h('div.home-bar'))
    }
    const slabs = Array.from({ length: 9 }, (_, i) => h('div.slab' + (i ? '.edge' : ''), { style: { transform: `translateZ(${-10 + i * 1.2}px)` } }))
    this.el = h('div.phone', { style: { zoom } }, slabs, h('div.face', this.screen, h('div.hole')))
    this.w = 427 * zoom; this.h = 906 * zoom
  }
  /** x and y: where the middle of the phone sits, in pixels of the frame. */
  place(x, y, { s = 1, rx = 0, ry = 0, rz = 0, depth = 2200 } = {}) {
    const z = this.zoom
    css(this.el, { transform: `perspective(${depth / z}px) translate(${(x / z - 213.5).toFixed(3)}px, ${(y / z - 453).toFixed(3)}px) rotateZ(${rz.toFixed(3)}deg) rotateX(${rx.toFixed(3)}deg) rotateY(${ry.toFixed(3)}deg) scale(${s.toFixed(5)})` })
  }
}

/** A text of Claude's whose words flow in. Backticks set code. */
export class Stream {
  constructor(source) {
    this.words = []
    this.el = h('div.claude')
    source.split(' ').forEach(word => {
      const w = h('span.w')
      const [, code, rest] = word.match(/^`([^`]+)`(.*)$/) ?? []
      if (code) w.append(h('code', code), rest); else w.append(word)
      this.words.push(w); this.el.append(w, ' ')
    })
  }
  /** Words that are still to come take no room, so the text grows like in the app. */
  draw(shown) {
    this.words.forEach((w, i) => css(w, { display: i < shown ? 'inline' : 'none', opacity: clamp(shown - i).toFixed(3) }))
    css(this.el, { display: shown > 0 ? 'block' : 'none' })
  }
}

export const you = words => h('div.you', words)
export const did = (tool, what, add, del) => h('div.did', h('b', tool), h('span', what), add ? h('span.add', '+' + add) : null, del ? h('span.del', '−' + del) : null, icon('right', 14))
export class Busy {
  constructor(word = 'Working…', size = 20) { this.spark = icon('spark', size, '#D97757'); this.word = h('span', word); this.el = h('div.busy', this.spark, this.word) }
  draw(b) { css(this.spark, { transform: `rotate(${(b * 60 % 360).toFixed(2)}deg) scale(${(1 + .12 * Math.sin(b * 6)).toFixed(4)})` }) }
}

export class Steps {
  constructor(title, list) {
    this.rows = list.map(name => {
      const ahead = h('i.ahead'), spin = h('i.spin'), tick = icon('check', 20, '#6CBF75'), label = h('span', name)
      return { ahead, spin, tick, label, el: h('div.step', h('span.dot', ahead, spin, tick), label) }
    })
    this.el = h('div.steps', h('h4', title, icon('chevron', 17, '#9C9C9C')), this.rows.map(r => r.el))
  }
  /** ticks: the beat at which each step is done. */
  draw(b, start, ticks) {
    this.rows.forEach((r, i) => {
      const from = i ? ticks[i - 1] : start, done = b >= ticks[i], now = !done && b >= from
      css(r.ahead, { visibility: !done && !now ? 'visible' : 'hidden' })
      css(r.spin, { visibility: now ? 'visible' : 'hidden', transform: `rotate(${(b * 200 % 360).toFixed(1)}deg)` })
      css(r.tick, { visibility: done ? 'visible' : 'hidden', transform: `scale(${(done ? 1 + 1.1 * (1 - go(b, ticks[i], ticks[i] + .5)) : 1).toFixed(4)})` })
      css(r.label, { color: done ? '#9C9C9C' : now ? '#FFFFFF' : '#C4C4C4' })
    })
  }
}

export class Ask {
  constructor(title = 'Allow Bash?', command = 'npm test') {
    this.note = h('em', 'Waiting for you'); this.no = h('span', 'Deny'); this.yes = h('span.yes', 'Allow')
    this.el = h('div.ask', h('h4', h('span', title), this.note), h('pre', command), h('div.acts', this.no, this.yes))
  }
}

export class Pc {
  constructor(zoom, { title = 'Login bug', chats = ['Login bug', 'Dark mode', 'Faster checkout', 'Release notes'] } = {}) {
    this.zoom = zoom
    this.talk = h('div.talk'); this.composer = new Composer()
    this.spark = icon('spark', 15, '#D97757')
    this.el = h('div.pc', { style: { zoom } },
      h('div.side', h('div.dots', h('i'), h('i'), h('i')), h('p', icon('plus', 17), 'New chat'), h('p', icon('search', 17), 'Search'), h('h5', 'shop-app'), chats.map((c, i) => h('p' + (i ? '' : '.on'), i ? h('span', { style: { width: '15px' } }) : this.spark, c))),
      h('div.main', h('div.bar', title, h('small', 'shop-app · main')), this.talk, this.composer.el))
    this.w = 1280 * zoom; this.h = 800 * zoom
  }
  place(x, y, { s = 1, rx = 0, ry = 0, rz = 0, depth = 2400 } = {}) {
    const z = this.zoom
    css(this.el, { transform: `perspective(${depth / z}px) translate(${(x / z - 640).toFixed(3)}px, ${(y / z - 400).toFixed(3)}px) rotateZ(${rz.toFixed(3)}deg) rotateX(${rx.toFixed(3)}deg) rotateY(${ry.toFixed(3)}deg) scale(${s.toFixed(5)})` })
  }
  spin(b) { css(this.spark, { transform: `rotate(${(b * 60 % 360).toFixed(2)}deg)` }) }
}

export const typed = (words, b, from, to) => words.slice(0, Math.round(clamp((b - from) / (to - from)) * words.length))
