// Pictures of single beats, for checking: node shoot.mjs out.png 0.5 4.2 ...
import { open } from './browser.mjs'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
const [out, ...beats] = process.argv.slice(2)
const dir = '../.local/trailer/shots'; mkdirSync(dir, { recursive: true })
const { page, close, shot } = await open()
const files = []
for (const b of beats) { await page.evaluate(b => seek(b * BEAT), +b); const f = `${dir}/b${b}.png`; writeFileSync(f, await shot()); files.push(f) }
await close()
const cols = Math.min(files.length, +(process.env.COLS ?? 3)), w = +(process.env.WIDTH ?? 640), hh = Math.round(w * 9 / 16)
spawnSync('ffmpeg', ['-v', 'error', '-y', ...files.flatMap(f => ['-i', f]), '-filter_complex', files.map((_, i) => `[${i}:v]scale=${w}:${hh}[v${i}];`).join('') + files.map((_, i) => `[v${i}]`).join('') + (files.length > 1 ? `xstack=inputs=${files.length}:layout=${files.map((_, i) => `${(i % cols) * w}_${Math.floor(i / cols) * hh}`).join('|')}:fill=gray` : 'null'), '-frames:v', '1', out], { stdio: 'inherit' })
