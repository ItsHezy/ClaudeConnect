// Opens the page in a headless browser. Needs playwright-core and its Chromium; PLAYWRIGHT names the folder it lies in.
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, dirname, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const { chromium } = createRequire(process.env.PLAYWRIGHT ?? 'F:/Claude/CapCUtFree/ui/')('playwright-core')
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.ttf': 'font/ttf' }

export async function open(pages = 1) {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^[\\/]+/, '') || 'index.html'
    try { const data = await readFile(join(here, path)); res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }); res.end(data) } catch { res.writeHead(404).end() }
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const all = []
  for (let i = 0; i < pages; i++) {
    const browser = await chromium.launch({ args: ['--font-render-hinting=none', '--force-color-profile=srgb'] })
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
    page.on('pageerror', e => { console.error('page:', e.stack); process.exit(1) }); page.on('console', m => m.type() === 'error' && console.error('console:', m.text()))
    await page.goto(`http://127.0.0.1:${server.address().port}/`)
    await page.waitForFunction('window.ready', null, { timeout: 15000 })
    const cdp = await page.context().newCDPSession(page)
    all.push({ page, browser, shot: async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })).data, 'base64') })
  }
  return { ...all[0], all, close: async () => { await Promise.all(all.map(p => p.browser.close())); server.close() } }
}
