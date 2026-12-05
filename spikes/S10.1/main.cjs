// S10.1 capture spike (throwaway): what does streaming the desktop cost?
// Run from the repo root: desktop/node_modules/.bin/electron spikes/S10.1/main.cjs
// Captures the primary display with getDisplayMedia in a hidden sandboxed window, encodes it
// through a loopback RTCPeerConnection, and records bitrate, fps and CPU for each setting.
const { app, BrowserWindow, desktopCapturer, screen, session } = require('electron')
const { writeFileSync, appendFileSync } = require('node:fs')
const { join } = require('node:path')
const os = require('node:os')

const OUT = join(__dirname, process.env.CAPS === '1' ? 'results-caps.jsonl' : 'results.jsonl')
const RUN_S = Number(process.env.RUN_S ?? 20)
const CONFIGS = []
if (process.env.CAPS === '1') {
  // Second pass: the busy screen at 720p15 under a bitrate cap (S10.3's setting).
  for (const maxKbps of [500, 1000, 1500])
    for (const codec of ['VP8', 'H264']) CONFIGS.push({ scene: 'busy', w: 1280, h: 720, fps: 15, codec, maxKbps })
} else {
for (const scene of ['static', 'busy'])
  for (const [w, h] of [[1920, 1080], [1280, 720]])
    for (const fps of [15, 30]) CONFIGS.push({ scene, w, h, fps, codec: 'VP8' })
CONFIGS.push({ scene: 'busy', w: 1280, h: 720, fps: 15, codec: 'H264' })
CONFIGS.push({ scene: 'busy', w: 1280, h: 720, fps: 30, codec: 'H264' })
}

const cpuNow = () => app.getAppMetrics().reduce((n, m) => n + m.cpu.percentCPUUsage, 0)
// Whole machine, in % of all cores: includes Windows' own capture work (DWM), which the app's
// metrics don't see.
let lastTimes
const systemCpu = () => {
  const t = os.cpus().reduce((a, c) => ({ busy: a.busy + c.times.user + c.times.sys + c.times.irq, all: a.all + c.times.user + c.times.sys + c.times.irq + c.times.idle + c.times.nice }), { busy: 0, all: 0 })
  const pct = lastTimes ? (100 * (t.busy - lastTimes.busy)) / (t.all - lastTimes.all) : 0
  lastTimes = t
  return +pct.toFixed(1)
}

app.whenReady().then(async () => {
  writeFileSync(OUT, '')
  const displays = screen.getAllDisplays()
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
  const env = {
    kind: 'env', electron: process.versions.electron, chrome: process.versions.chrome,
    cpu: os.cpus()[0].model, cores: os.cpus().length, ramGb: Math.round(os.totalmem() / 2 ** 30),
    os: os.release(),
    displays: displays.map((d) => ({ id: d.id, size: d.size, scale: d.scaleFactor, primary: d.id === screen.getPrimaryDisplay().id })),
    screenSources: sources.map((s) => ({ id: s.id, display_id: s.display_id }))
  }
  appendFileSync(OUT, JSON.stringify(env) + '\n')
  console.log(JSON.stringify(env))

  const primary = sources.find((s) => s.display_id === String(screen.getPrimaryDisplay().id)) ?? sources[0]
  session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => cb({ video: primary }))

  const busy = new BrowserWindow({ width: 1280, height: 720, x: 0, y: 0, show: false, frame: false,
    webPreferences: { sandbox: true, contextIsolation: true } })
  await busy.loadFile(join(__dirname, 'busy.html'))

  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  let resolveRun
  win.webContents.on('console-message', (event) => {
    const text = event.message
    if (!text.startsWith('{')) return console.log('page:', text)
    const result = JSON.parse(text)
    if (result.kind === 'warm') { cpuNow(); systemCpu(); return }
    resolveRun?.(result)
  })

  // Baseline: the app idle, nothing captured.
  cpuNow(); systemCpu(); await new Promise((r) => setTimeout(r, RUN_S * 1000))
  const idle = { kind: 'baseline', cpuPct: +cpuNow().toFixed(1), systemPct: systemCpu() }
  appendFileSync(OUT, JSON.stringify(idle) + '\n'); console.log(JSON.stringify(idle))

  for (const config of CONFIGS) {
    if (config.scene === 'busy') busy.showInactive(); else busy.hide()
    const done = new Promise((r) => { resolveRun = r })
    await win.loadFile(join(__dirname, 'capture.html'), { query: { ...Object.fromEntries(Object.entries(config).map(([k, v]) => [k, String(v)])), runS: String(RUN_S) } })
    const result = await done
    const row = { kind: 'run', ...config, ...result, cpuPct: +cpuNow().toFixed(1), systemPct: systemCpu() }
    appendFileSync(OUT, JSON.stringify(row) + '\n'); console.log(JSON.stringify(row))
  }
  busy.destroy()
  app.quit()
})
