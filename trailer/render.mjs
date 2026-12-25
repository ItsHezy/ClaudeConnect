// Renders the picture: node render.mjs out.mp4 [from beat] [to beat]
// Several browsers share the work. Each frame is the mean of moments within half a frame, which gives motion blur:
// SUB of them where things move fast, two elsewhere.
import { open } from './browser.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
const FPS = 60, SUB = +(process.env.SUB ?? 8), PAGES = +(process.env.PAGES ?? 6), BEAT = 60 / 114
const FAST = [[4, 4.4], [9.95, 11.45], [12, 13.6], [13.7, 15], [16, 16.8], [18.95, 20.6], [24, 24.8], [25, 25.3], [26, 26.3], [27, 27.3], [27.5, 27.8], [28, 29.3], [31.7, 32.6], [33.2, 34.5], [36, 37.1], [40, 40.45], [41, 41.45], [42, 42.45], [43, 43.45], [44, 44.7], [45.4, 46.2], [47.3, 49.3], [50.5, 50.9], [52, 53.6]]
const fast = n => { const b = n / FPS / BEAT; return FAST.some(([a, z]) => b >= a - .03 && b < z) }
const [out, from = '0', to = '58'] = process.argv.slice(2)
const first = Math.round(+from * BEAT * FPS), last = Math.round(+to * BEAT * FPS), total = last - first
const dir = resolve(process.env.WORK ?? '../.local/trailer/parts'); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true })
const { all, close } = await open(PAGES)
const begun = Date.now(); let done = 0
const parts = await Promise.all(all.map(async ({ page, shot }, w) => {
  const a = first + Math.round(total * w / PAGES), z = first + Math.round(total * (w + 1) / PAGES), file = join(dir, `${w}.mp4`)
  const mix = SUB > 1 ? `format=gbrp,tmix=frames=${SUB}:weights=${Array(SUB).fill(1).join(' ')},select='eq(mod(n\\,${SUB})\\,${SUB - 1})',setpts=N/${FPS}/TB,` : ''
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS * SUB), '-c:v', 'png', '-i', '-', '-vf', `${mix}scale=out_color_matrix=bt709:out_range=tv,format=yuv420p`, '-r', String(FPS), '-c:v', 'libx264', '-preset', 'medium', '-crf', process.env.CRF ?? '14', '-g', '60', '-threads', '2', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', file], { stdio: ['pipe', 'inherit', 'inherit'] })
  for (let n = a; n < z; n++) {
    const takes = fast(n) ? SUB : Math.min(2, SUB)
    for (let i = 0; i < takes; i++) {
      await page.evaluate(t => seek(t), (n + i / takes / 2) / FPS)
      const png = await shot()
      for (let k = 0; k < SUB / takes; k++) if (!ff.stdin.write(png)) await new Promise(r => ff.stdin.once('drain', r))
    }
    if (++done % 200 === 0) console.log(`${done}/${total} frames, ${((Date.now() - begun) / 1000).toFixed(0)} s`)
  }
  ff.stdin.end(); await new Promise((ok, no) => ff.on('close', c => c ? no(new Error('ffmpeg ' + c)) : ok()))
  return file
}))
await close()
writeFileSync(join(dir, 'list.txt'), parts.map(p => `file '${p.replaceAll('\\', '/')}'`).join('\n'))
spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-c', 'copy', out], { stdio: 'inherit' })
console.log(`${total} frames in ${((Date.now() - begun) / 1000).toFixed(0)} s`)
