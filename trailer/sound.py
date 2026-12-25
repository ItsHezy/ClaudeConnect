"""The sound of the trailer, made from scratch: music.wav and effects.wav, both on the beat grid of the picture.
Usage: python sound.py <folder>"""
import sys, os
import numpy as np
from scipy.signal import butter, sosfilt, fftconvolve
from scipy.io import wavfile

SR, BPM = 48000, 114
BEAT = 60 / BPM
LENGTH = 58 * BEAT
N = int(SR * (LENGTH + .02))
rng = np.random.default_rng(7)

def bus(): return np.zeros((N, 2))
def at(b): return int(round(b * BEAT * SR))
def note(m): return 440 * 2 ** ((m - 69) / 12)
def tt(d): return np.arange(int(d * SR)) / SR
def filt(x, kind, f, order=2): return sosfilt(butter(order, np.array(f) / (SR / 2), kind, output='sos'), x, axis=0)
def put(track, b, x, gain=1., pan=0.):
    i = at(b)
    if x.ndim == 1: x = np.stack([x * np.cos((pan + 1) * np.pi / 4), x * np.sin((pan + 1) * np.pi / 4)], 1) * 1.414
    if i < 0: x, i = x[-i:], 0
    n = min(len(x), N - i)
    if n > 0: track[i:i + n] += x[:n] * gain
def fade(x, a=.002, r=.01):
    n, m = max(1, int(a * SR)), max(1, int(r * SR)); x = x.copy(); x[:n] *= np.linspace(0, 1, n)[:len(x)] if x.ndim == 1 else np.linspace(0, 1, n)[:, None]; e = np.linspace(1, 0, min(m, len(x))); x[-len(e):] *= e if x.ndim == 1 else e[:, None]; return x

def blep(p, d):
    out = np.zeros_like(p); a = p < d; t = p[a] / d[a]; out[a] = t + t - t * t - 1
    b = p > 1 - d; t = (p[b] - 1) / d[b]; out[b] = t * t + t + t + 1; return out
def phase(f, n, start=0.):
    d = np.broadcast_to(np.asarray(f, float) / SR, n); return (start + np.cumsum(d)) % 1, d
def saw(f, n, start=0.): p, d = phase(f, n, start); return 2 * p - 1 - blep(p, d)
def pulse(f, n, w=.5, start=0.):
    p, d = phase(f, n, start); q = (p + 1 - w) % 1; return np.where(p < w, 1., -1.) + blep(p, d) - blep(q, d)
def sweep(x, lo, hi, kind='low', q=2, block=256):
    """Filter whose cutoff glides from lo to hi."""
    out, z = np.empty_like(x), None
    for i in range(0, len(x), block):
        f = lo * (hi / lo) ** (i / len(x)); sos = butter(q, min(.95, f / (SR / 2)), kind, output='sos')
        if z is None: z = np.zeros((sos.shape[0], 2) + x.shape[1:])
        out[i:i + block], z = sosfilt(sos, x[i:i + block], axis=0, zi=z)
    return out
def fat(f, d, cut, bright=6., shape=.35):
    """Bass note: harmonics whose upper end closes like a filter. shape mixes in the square."""
    t = tt(d); c = f * 1.2 + cut * np.exp(-t * bright); x = np.zeros_like(t)
    for h in range(1, 48):
        if h * f > 9000: break
        x += np.sin(2 * np.pi * h * f * t + h * .3) / h * (1 if h % 2 else 1 - shape) / (1 + (h * f / c) ** 4)
    return x

# ---------- drums ----------
def kick(d=.36, low=47):
    t = tt(d); f = low + 150 * np.exp(-t * 34) + 700 * np.exp(-t * 260)
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 8.5) + rng.normal(size=len(t)) * np.exp(-t * 500) * .3
    return fade(np.tanh(x * 2.1) * .92, .0005, .04)
def clap():
    t = tt(.34); e = sum(np.where(t > o, np.exp(-(t - o) * 170), 0) for o in (0, .011, .022)) * .55 + np.where(t > .03, np.exp(-(t - .03) * 17), 0)
    x = rng.normal(size=(len(t), 2)) * e[:, None]; x = filt(x, 'band', [900, 7800]); body = np.sin(2 * np.pi * 195 * t) * np.exp(-t * 34) * .55
    return fade(np.tanh((x * 1.5 + body[:, None]) * 1.3) * .7, .0005)
def hat(d=.05, open_=False):
    t = tt(.2 if open_ else d + .03); x = rng.normal(size=(len(t), 2)) * .5 + np.sign(np.sin(2 * np.pi * 7300 * t) * np.sin(2 * np.pi * 5110 * t))[:, None] * .3
    return fade(filt(x, 'high', 7600, 4) * np.exp(-t * (17 if open_ else 75))[:, None], .0005)
def noise(d, lo, hi, kind='band', curve=2., q=2):
    n = int(d * SR); x = sweep(rng.normal(size=(n, 2)), lo, hi, 'low', q); x = filt(x, 'high', 160); return fade(x * (np.linspace(0, 1, n) ** curve)[:, None], .01, .006)
def boom(d=2.6, low=34):
    t = tt(d); f = low + 60 * np.exp(-t * 9); x = np.tanh(np.sin(2 * np.pi * np.cumsum(f) / SR) * 1.9) * np.exp(-t * 1.9)
    c = filt(rng.normal(size=(len(t), 2)), 'low', 3800) * np.exp(-t * 7)[:, None] * .9 + filt(rng.normal(size=(len(t), 2)), 'high', 3000) * np.exp(-t * 3.2)[:, None] * .16
    return fade(x[:, None] * .95 + c, .0005, .3)

def space(x, d=1.5, bright=5200, pre=.012):
    t = tt(d); ir = rng.normal(size=(len(t), 2)) * np.exp(-t * 6.9 / d)[:, None]; ir = filt(filt(ir, 'low', bright), 'high', 260); ir /= np.sqrt((ir ** 2).sum(0))
    wet = np.stack([fftconvolve(x[:, c], ir[:, c])[:N] for c in (0, 1)], 1); k = int(pre * SR); return np.concatenate([np.zeros((k, 2)), wet[:N - k]])
def echo(x, beats=.75, keep=.42, times=5):
    out = np.zeros_like(x); y = x
    for i in range(1, times): k = at(beats * i); out[k:] += (y[:N - k] * keep ** i)[:, ::(-1 if i % 2 else 1)]
    return filt(out, 'high', 500)

# ---------- music ----------
F = 41  # F2
ROOTS = {0: F, 1: F - 4, 2: F + 3, 3: F - 2}                         # Fm Db Ab Eb
CHORDS = {0: (53, 60, 65, 68, 72), 1: (49, 56, 61, 65, 68), 2: (56, 60, 63, 68, 72), 3: (51, 58, 63, 67, 70)}
BARS = {12 + 4 * i: c for i, c in enumerate([0, 1, 2, 3, 0, 1, 2, 3, 1, 3])}
chord = lambda b: BARS[12 + 4 * int((b - 12) // 4)]

drums, bass, keys, lead, pad, hits = (bus() for _ in range(6))
kicks = []
def K(b, g=1.): kicks.append(b); put(drums, b, kick(), g)
def C(b, g=1.): put(drums, b, clap(), .86 * g)
def T(b, g=1., o=False): put(drums, b, hat(open_=o), .4 * g, .2 * (-1) ** int(b * 4))

# The quiet part: a small pattern far away, then only a heartbeat.
def pluck(m, d=.3, w=.25, soft=1800):
    t = tt(d); return fade(filt(pulse(note(m), len(t), w), 'low', soft) * np.exp(-t * 11), .002, .03)
for i in range(16):
    m = (65, 72, 77, 72, 68, 72, 80, 72)[i % 8]; put(keys, i / 4, pluck(m, soft=1300 + i * 110), .2 * (.6 + i / 30), .35 * (-1) ** i)
    if i % 4 == 0: put(drums, i / 4, filt(kick(), 'low', 420), .62)
for b in (4, 5): put(drums, b, filt(kick(), 'low', 320), .55); put(drums, b + .28, filt(kick(), 'low', 130), .3)
for b in (6, 7, 8): put(drums, b, filt(kick(), 'low', 260), .5); put(drums, b + .28, filt(kick(), 'low', 95), .26)
for b, m in ((4, 65), (5, 68), (6, 65), (7.5, 60)): put(keys, b, pluck(m, .7, .5, 900), .13)
n = int(9.4 * BEAT * SR); t = np.arange(n) / SR
drone = sum(saw(note(m) * (1 + dt), n, rng.random()) for m in (29, 41, 48) for dt in (-.002, .002)) / 6
put(pad, 0, fade(sweep(drone, 130, 260) * .5, 1.2, .3), .55)
# 9 to 11.5: it wakes up.
n = int(2.5 * BEAT * SR); r = np.linspace(0, 1, n)
put(pad, 9, fade(sweep(sum(saw(note(m) * 2 ** (r * 1.0) * (1 + dt), n, rng.random()) for m in (53, 60, 65) for dt in (-.006, 0, .006)) / 9, 260, 7000) * r ** 1.5, .01, .01), .75)
put(hits, 9, noise(2.5 * BEAT, 300, 11000, curve=2.4), .3)
for i in range(20):
    b = 9 + 2.5 * (1 - (1 - i / 20) ** 1.0) if i < 8 else 10 + (i - 8) / 8
    if b < 11.5: put(drums, b, clap(), .1 + .28 * (b - 9) / 2.5)

# The drop.
breakdown = lambda b: 28 <= b < 32
RIFF = [(0, .7, 0), (.75, .2, 0), (1.25, .2, 12), (1.5, .45, 0), (2.25, .2, 0), (2.5, .4, 7), (3, .2, 12), (3.25, .2, 10), (3.5, .45, 7)]
for bar in BARS:
    c = BARS[bar]; quiet = breakdown(bar)
    for i in range(4):
        b = bar + i
        if quiet: put(drums, b, filt(kick(), 'low', 260), .6); T(b + .5, .5); continue
        if bar == 40: K(b); C(b, .8); [T(b + j / 4, 1.) for j in (1, 2, 3)]; continue
        K(b); C(b) if i % 2 else None
        for j in range(4): T(b + j / 4, (.5, .75, 1.35, .7)[j], o=j == 2)
    if not quiet and bar != 40: K(bar + 2.75, .7) if bar % 8 == 4 else K(bar + 3.5, .6)
    for s, d, up in RIFF:
        if bar == 40: continue
        f = note(ROOTS[c] + up); g = .3 if quiet else .62
        x = fat(f, d * BEAT, 380 if quiet else 2600, 7 if d > .3 else 13); sub = np.sin(2 * np.pi * note(ROOTS[c] - (12 if ROOTS[c] > 43 else 0)) * tt(d * BEAT))
        put(bass, bar + s, fade(np.tanh(x * 1.9) * .5 + sub * .5, .003, .012), g)
    # Chords, pumping under the kick.
    n = int(4 * BEAT * SR)
    for side in (-1, 1):
        x = sum(saw(note(m) * 2 ** (dt * side / 1200 + (side * .7) / 1200), n, rng.random()) for m in CHORDS[c] for dt in (-13, -5, 4, 12)) / 20
        x = sweep(x, 500, 1500) if quiet else filt(x, 'low', 6200 if bar >= 36 or bar == 12 else 3000)
        put(keys, bar, fade(x, .004, .02), .5 if bar != 40 else 0, side * .85)
# Four stabs for the four cards.
for i, c in enumerate((0, 1, 2, 3)):
    b = 40 + i
    for s, d in ((0, .42), (.5, .2), (.75, .2)):
        n = int(d * BEAT * SR); x = sum(saw(note(m) * (1 + dt), n, rng.random()) for m in CHORDS[c] for dt in (-.007, .007)) / 6
        put(keys, b + s, fade(filt(x, 'low', 5200), .002, .02), .62); put(bass, b + s, fade(np.tanh(fat(note(ROOTS[c]), d * BEAT, 3000, 9) * 2) * .5 + np.sin(2 * np.pi * note(ROOTS[c] - (12 if ROOTS[c] > 43 else 0)) * tt(d * BEAT)) * .45, .003, .012), .66)

# The tune. Pairs of (beat in the phrase, pitch, length).
TUNE = [(0, 77, .5), (.5, 80, .25), (.75, 84, .5), (1.5, 82, .25), (1.75, 80, .25), (2, 82, .5), (2.5, 80, .25), (2.75, 77, .75), (3.5, 75, .5),
        (4, 77, .5), (4.5, 80, .25), (4.75, 85, .5), (5.5, 84, .25), (5.75, 80, .25), (6, 82, .75), (7, 80, .25), (7.25, 77, .25), (7.5, 75, .25), (7.75, 72, .25)]
def sing(start, upto=8., g=1.):
    for s, m, d in TUNE:
        if s >= upto: continue
        n = int(d * BEAT * SR * .94); t = np.arange(n) / SR; f = note(m) * (1 + .006 * np.sin(2 * np.pi * 6 * t) * np.clip((t - .12) * 6, 0, 1)) * (1 + .05 * np.exp(-t * 90))
        x = pulse(f, n, .25) * .55 + pulse(f * 1.004, n, .5) * .3 + saw(f / 2, n) * .28
        put(lead, start + s, fade(filt(x, 'low', 8200) * (.65 + .35 * np.exp(-t * 7)), .002, .012), .3 * g)
LAST = [(0, 75, .5), (.5, 79, .25), (.75, 82, .5), (1.5, 84, .25), (1.75, 82, .25), (2, 87, .75), (3, 84, .25), (3.25, 82, .25), (3.5, 79, .5)]
sing(12, 4); sing(34, 2, .9); sing(36, 4); sing(44, 4)
TUNE = LAST; sing(48, 4)
# Arpeggio, one part of the pulse in every bar with drums.
for bar in BARS:
    if bar in (12, 40): continue
    tones = CHORDS[BARS[bar]][1:]
    for i in range(16):
        g = (.1 if breakdown(bar) else .2 if bar in (16, 20, 24, 32) else .11) * (1.25 if i % 4 == 0 else 1); put(lead, bar + i / 4, pluck(tones[(i * 3) % 4] + 12 * (1 + (i // 4) % 2), .16, .125, 1600 + 220 * i if breakdown(bar) else 6500), g, .5 * (-1) ** i)
# Fills and rises into the next part.
for a, z, g in ((22, 24, .15), (32, 34, .24), (38, 40, .15), (50, 52, .24)): put(hits, a, noise((z - a) * BEAT, 500, 12000, curve=2.2), g)
for i in range(8): C(33 + i / 8, .25 + i * .07); C(51 + i / 8, .25 + i * .07)
for b, g in ((12, 1.), (34, .62), (52, 1.05)): put(hits, b, boom(), .8 * g)
for b in (16, 24, 36, 44): put(hits, b, boom(1.1, 40), .3)

# The end: one chord that rings out.
n = int(6 * BEAT * SR); t = np.arange(n) / SR
for side in (-1, 1):
    x = sum(saw(note(m) * 2 ** (dt * side / 1200), n, rng.random()) for m in (41, 53, 60, 65, 68, 72, 77) for dt in (-12, -4, 5, 13)) / 26
    put(keys, 52, fade(sweep(x, 9000, 260) * np.exp(-t * .62), .002, .5), .95, side * .85)
put(bass, 52, fade(np.sin(2 * np.pi * note(29) * t) * np.exp(-t * 1.5), .002, .4), .6); K(52, 1.)
for i, m in enumerate((77, 84, 80, 89)): put(lead, 52 + i * .5 + (.25 if i == 3 else 0), pluck(m, .8, .25, 7000), .2, .3 * (-1) ** i)

duck = np.ones(N)
for b in kicks:
    i = at(b); m = int(.3 * SR); e = 1 - .82 * np.exp(-np.arange(m) / SR * 15) * np.clip(1 - np.arange(m) / m, 0, 1); j = min(m, N - i); duck[i:i + j] = np.minimum(duck[i:i + j], e[:j])
duck = duck[:, None]
music = drums * .84 + bass * duck * .58 + (keys * 1.5 + pad) * duck + (lead * 1.6 + echo(lead) * 1.2) * (.55 + .45 * duck) + hits * .9
music += space(keys * .34 + lead * .7 + hits * .3 + drums * .05, 1.7) * .55 * (.4 + .6 * duck)
gate = np.ones(N); gate[at(11.5):at(12)] = 0.; k = int(.03 * SR); gate[at(11.5):at(11.5) + k] = np.linspace(1, 0, k); music *= gate[:, None]

# ---------- effects ----------
fx, wet = bus(), bus()
def E(b, x, g=1., pan=0., w=.25): put(fx, b, x, g, pan); put(wet, b, x, g * w, pan)
def key(g=1.):
    t = tt(.05); x = filt(rng.normal(size=len(t)), 'band', [1300 + rng.random() * 900, 6500]) * np.exp(-t * 190) + np.sin(2 * np.pi * (175 + rng.random() * 50) * t) * np.exp(-t * 120) * .7; return fade(x, .0005) * g
def blip(m, d=.13, w=.25, fall=22): t = tt(d); return fade(pulse(note(m) * np.ones(len(t)), len(t), w) * np.exp(-t * fall), .001, .01)
def slide(a, z, d, w=.5, curve=1.): r = np.linspace(0, 1, int(d * SR)); return fade(pulse(note(a + (z - a) * r ** curve), len(r), w) * (1 - r * .6), .002, .02)
def whoosh(d=.45, top=5200, peak=.6): n = int(d * SR); r = np.linspace(0, 1, n); e = np.where(r < peak, (r / peak) ** 2.2, ((1 - r) / (1 - peak)) ** 1.6); x = rng.normal(size=(n, 2)); k = int(n * peak); return fade(np.concatenate([sweep(x[:k], 350, top), sweep(x[k:], top, 600)]) * e[:, None], .004)
def thud(f=90, d=.22): t = tt(d); return fade(np.tanh(np.sin(2 * np.pi * np.cumsum(f * (.55 + np.exp(-t * 24))) / SR) * 1.8) * np.exp(-t * 15) + filt(rng.normal(size=len(t)), 'low', 1500) * np.exp(-t * 60) * .5, .0005)
def bell(m, d=.9): t = tt(d); return fade((np.sin(2 * np.pi * note(m) * t) + .4 * np.sin(2 * np.pi * note(m) * 2.76 * t) * np.exp(-t * 9)) * np.exp(-t * 6), .001, .05)

for i in range(31): E(.05 + i * 2.25 / 31, key(.5 + rng.random() * .4), .5, rng.random() * .3 - .15, .06)
E(2.75, thud(150, .1), .5); E(2.8, slide(60, 79, .11), .13); E(3.0, blip(77, .1), .07)
for b in np.arange(4, 6, .25): E(b, key(.9), .35, .3, .4)
E(3.85, whoosh(.3, 3000), .2); E(4.5, blip(72), .16); E(4.62, blip(67), .14)
for b in (6.2, 7.0, 7.8, 8.6): n = int(.42 * SR); r = np.linspace(0, 1, n); E(b, filt(rng.normal(size=n), 'band', [260, 900]) * np.sin(r * np.pi) ** 2, .1)
E(9, blip(77, .08), .16); E(9.1, blip(84, .16), .16)
E(10.0, slide(55, 43, .22), .1); E(10.45, slide(48, 84, .34, .25, .7), .24); E(10.6, whoosh(.5, 7000, .8), .5)
E(11.62, bell(89), .15, 0, .6); E(11.62, blip(96, .2, .125), .08, 0, .6)
E(12, thud(70, .4), .7)
for i in range(26): E(12.03 + (i / 26) ** 1.4 * 1.5, blip(rng.choice([65, 68, 72, 77, 80, 84, 89, 92]), .06, .25), .075 * (1 - i / 30), rng.random() * 1.6 - .8, .4)
E(13.62, whoosh(.5, 5200, .55), .5, .3); E(14.2, thud(110), .3)
E(15.75, whoosh(.32, 6000, .75), .42)
for i in range(35): E(16.25 + i * 2.35 / 35, key(.5 + rng.random() * .4), .42, .2, .04)
E(19, thud(160, .1), .5); E(19.02, slide(62, 86, .16, .25), .16); E(19.75, whoosh(.28, 5000, .8), .3)
for i in range(17): E(19.95 + i / 7.6, blip(89 + (i * 5) % 7, .025, .125, 60), .035, rng.random() * .6, .2)
E(23.75, whoosh(.3, 6000, .8), .4)
for b, m in ((25, 77), (26, 80), (27, 84), (27.5, 89)): E(b, blip(m, .09), .2); E(b + .13, blip(m + 12, .24, .25, 12), .17); E(b, thud(130, .12), .3)
E(27.75, whoosh(.3, 6000, .8), .4)
t = tt(.36); E(28.5, fade(np.tanh(np.sin(2 * np.pi * 152 * t) * 3) * (np.sin(2 * np.pi * 21 * t) > -.35) * .5, .003, .03), .32)
E(28.5, bell(84), .2, .2, .5); E(28.72, bell(89), .2, .2, .5); E(31.8, whoosh(.25, 5000, .8), .3)
E(33.25, thud(170, .1), .6); E(33.25, key(1.), .7); E(33.27, slide(60, 96, .36, .25, .8), .13); E(33.3, whoosh(.42, 9000, .85), .45)
for i, m in enumerate((77, 80, 84, 89)): E(34 + i * .125, blip(m, .22, .25, 12), .16, 0, .4)
for b in (35, 36): E(b, thud(120, .12), .3)
E(35, bell(89, .5), .16)
E(35.78, whoosh(.3, 6000, .75), .35)
for i, m in enumerate((72, 77, 84)): E(36.5 + i * .09, slide(m - 7, m, .09), .15, (i - 1) * .6)
for i in range(3): E(38.5 + i * .16 + 1, blip(84 + i * 4, .12), .1, (i - 1) * .6)
for b in (40, 41, 42, 43): E(b, thud(85, .2), .45); [E(b + j * .25, key(1.), .4, 0, .1) for j in range(4)]; E(b - .16, whoosh(.16, 7000, .85), .3)
E(43.75, whoosh(.3, 6000, .8), .35)
for b in (45, 46, 47): E(b, blip(65, .05), .05, -.4)
E(45.4, whoosh(.45, 3600, .6), .32, .4); E(47.0, slide(55, 43, .2), .09); E(47.4, slide(50, 86, .42, .25, .7), .2); E(47.4, whoosh(.55, 5000, .5), .3)
E(48.5, thud(64, .34), .8); E(48.5, slide(60, 74, .16), .13, .4); E(50.5, slide(66, 81, .1), .12, .4)
E(51.75, whoosh(.28, 7000, .85), .4); E(52, thud(60, .5), .7)
for i in range(18): E(52.02 + (i / 18) ** 1.3, blip(rng.choice([77, 80, 84, 89, 92]), .06), .05, rng.random() * 1.6 - .8, .4)
E(52.75, thud(120, .16), .55); E(52.77, slide(57, 72, .14), .1); E(54.45, bell(89), .13, .1, .6)
effects = fx + space(wet, 1.1) * .8

def save(name, x, peak):
    x = filt(x, 'high', 26); x = np.tanh(x * peak) ; os.makedirs(sys.argv[1], exist_ok=True); wavfile.write(os.path.join(sys.argv[1], name), SR, (np.clip(x[:N], -1, 1) * 32000).astype(np.int16)); print(name, 'peak %.2f rms %.3f' % (np.abs(x).max(), np.sqrt((x ** 2).mean())))
save('music.wav', music, .78); save('effects.wav', effects, .9)
