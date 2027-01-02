// 無頭瀏覽器腳本（smoke-ui、ui-shots、hit-targets、settings-effects）共用的小零件：
// 靜態伺服器、啟動瀏覽器、關瀏覽器、收尾清理、最小的 DevTools 連線、開頁與關頁、評估結果的取值、等頁面掛上的檢查、固定時間的假後台表。
// 這四支都是直接執行的腳本（import 會直接跑起來），共用的放這裡；這支只放「不會自己動作」的函式。
// 不要 import smoke-lib.mjs：它載入探測檔時會等探測檔載完，繞回來會互相等待（見 smoke-registry.mjs 的說明）。
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { removeOrReport } from '../../helpers/tmp-dir.mjs'
import { readDevToolsPort } from './devtools-port.mjs'

export const sleep = ms => new Promise(r => setTimeout(r, ms))
// 從 t0（毫秒時間戳）到現在過了幾秒（四捨五入）
export const secondsSince = t0 => Math.round((Date.now() - t0) / 1000)

// ---- 靜態伺服器：把 ui 資料夾原樣提供給無頭瀏覽器（只綁 127.0.0.1，見 listenLocal）----
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' }
export const makeStaticServer = ui => http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x')
  if (u.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return }
  const f = path.join(ui, decodeURIComponent(u.pathname))
  if (!f.startsWith(ui) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return }
  res.writeHead(200, { 'content-type': `${MIME[path.extname(f)] ?? 'application/octet-stream'}; charset=utf-8` })
  res.end(fs.readFileSync(f))
})

// 伺服器開在 127.0.0.1 的隨機埠，回傳網址（開不起來就丟出原因）
export const listenLocal = async server => {
  await new Promise((r, j) => { server.once('error', j); server.listen(0, '127.0.0.1', r) })
  return `http://127.0.0.1:${server.address().port}`
}

export const FIXED_RENDER_ARGS = Object.freeze(['--force-device-scale-factor=1', '--font-render-hinting=none', '--disable-partial-raster'])
export function launchBrowser({ browserPath, profile, fatal, fixedScale = false, detailed = false, exitNote = '' }) {
  const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    ...(fixedScale ? FIXED_RENDER_ARGS : []),
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank']
  const child = spawn(browserPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: detailed })
  let browserErr = ''
  if (detailed) child.stderr?.on('data', d => { browserErr = (browserErr + d).slice(-2000) })
  child.on('error', e => fatal(`瀏覽器啟動失敗：${e.message}`))
  const portFile = path.join(profile, 'DevToolsActivePort')
  const gone = () => child.exitCode !== null || (detailed && child.signalCode !== null)
  const ready = (async () => {
    // 機器忙時（CI）15 秒不夠；瀏覽器提早結束就不用等滿（detailed 時把結束碼和最後的錯誤訊息印出來）
    for (let i = 0; i < 400 && !fs.existsSync(portFile) && !gone(); i++) await sleep(150)
    if (!fs.existsSync(portFile)) throw new Error(detailed ? `瀏覽器沒有開出偵錯連線（${exitNote}結束碼 ${child.exitCode}、訊號 ${child.signalCode}）${browserErr ? `：${browserErr.slice(-500)}` : ''}` : '瀏覽器沒有開出偵錯連線')
    return await readDevToolsPort(portFile)   // #1954：剛建檔可能還鎖著（EBUSY）或沒寫完，短輪詢重試
  })()
  return { child, ready }
}

// 偵錯協定 console 事件的一個參數轉成文字
export const argText = a => a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : (a.description ?? a.type)

// 只關自己啟動並記下 PID 的那一棵（Windows 用 taskkill /T，其他平台直接 SIGKILL）
export const killTree = pid => {
  if (!pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
  else { try { process.kill(pid, 'SIGKILL') } catch { } }
}

export const installCleanup = ({ pid, profile, servers = [] }) => {
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    killTree(pid())
    for (const s of servers) { try { s.close() } catch { } }
    const dir = profile()
    if (dir) removeOrReport([dir])
  }
  process.on('exit', cleanup)
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { cleanup(); process.exit(130) })
  return cleanup
}

export const makeBrowserSession = ({ dirs }) => {
  const servers = dirs.map(makeStaticServer)
  let child = null, profile = ''
  const cleanup = installCleanup({ pid: () => child?.pid, profile: () => profile, servers })
  const start = async ({ browserPath, tmpPrefix, fatal, launch = {}, onLaunch }) => {
    profile = fs.mkdtempSync(path.join(os.tmpdir(), tmpPrefix))
    const browser = launchBrowser({ browserPath, profile, fatal, ...launch })
    child = browser.child
    onLaunch?.(child)
    const { port, wsPath } = await browser.ready
    return connect(`ws://127.0.0.1:${port}${wsPath}`)
  }
  const run = async ({ body, onError, onLaunch, ...startOpts }) => {
    try {
      const bases = await Promise.all(servers.map(listenLocal))
      const cdp = await start({ ...startOpts, onLaunch: onLaunch && (proc => onLaunch(proc, bases)) })
      await body(cdp, bases)
      cdp.close()
    } catch (e) { onError(e) } finally { cleanup() }
  }
  return { run, pid: () => child?.pid }
}

const GONE = '瀏覽器的偵錯連線斷了'
export const connect = url => new Promise((resolve, reject) => {
  const ws = new WebSocket(url)
  let seq = 0, gone = false, closing = false
  const pending = new Map(), handlers = new Set()
  ws.onmessage = m => {
    const d = JSON.parse(m.data)
    if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.reject(new Error(d.error.message)) : p.resolve(d.result) } else for (const h of handlers) h(d)
  }
  ws.onerror = () => reject(new Error('連不上瀏覽器的偵錯連線'))
  ws.onclose = () => {
    gone = true
    if (!closing) for (const p of pending.values()) p.reject(new Error(GONE))
    pending.clear()
  }
  ws.onopen = () => resolve({
    send: (method, params = {}, sessionId) => new Promise((res, rej) => {
      if (gone) { rej(new Error(GONE)); return }
      const id = ++seq
      pending.set(id, { resolve: res, reject: rej })
      ws.send(JSON.stringify({ id, method, params, sessionId }))
    }),
    on: h => { handlers.add(h); return () => handlers.delete(h) },
    alive: () => !gone,
    close: () => { closing = true; ws.close() },
  })
})

export const openTarget = async cdp => {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  return { targetId, sessionId, S: (m, p) => cdp.send(m, p, sessionId) }
}
export const closeTarget = (cdp, targetId) => cdp.send('Target.closeTarget', { targetId }).catch(() => {})

export const emulateReproducible = async S => {
  await S('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Taipei' })
  await S('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await S('Emulation.setFocusEmulationEnabled', { enabled: true })
}

export const evalValue = async (S, expression, awaitPromise = false) => (await S('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })).result.value
export const capturePng = async S => Buffer.from((await S('Page.captureScreenshot', { format: 'png' })).data, 'base64')

export const makeMountCheck = (S, expr) => async () => { try { return (await evalValue(S, expr)) ?? { ok: false, why: '頁面還沒就緒' } } catch { return { ok: false, why: '頁面還沒就緒' } } }

export const waitMounted = async (check, timeoutMs, { now = Date.now, nap = sleep, stalledMs = () => 0, pollMs = 200 } = {}) => {
  const start = now(), stalledAtStart = stalledMs()
  const credit = () => stalledMs() - stalledAtStart
  const expired = () => now() >= start + timeoutMs + credit()
  let c = await check()
  while (!c.ok) {
    if (expired()) { await nap(0); if (expired()) break }
    await nap(pollMs); c = await check()
  }
  return { ...c, waitedMs: now() - start, stalledMs: credit() }
}

// 假後台表有些時間是組表當下的真實時間（訊息時間「13:03」之類）：組表時把這個行程的 Date 暫時換成固定值 now（跟頁面的假時間同一個），
// 每個情境只組一次（快取），基準與新版用同一份。不這樣做，兩次組表差一分鐘就會誤報文字差異。
// tableFor、now（SMOKE_NOW）由呼叫端從 smoke-lib 傳進來（這支不 import smoke-lib）
export const makeTableAt = ({ tableFor, now }) => {
  const cache = new Map()
  return sc => {
    if (cache.has(sc.name)) return cache.get(sc.name)
    const Real = globalThis.Date
    globalThis.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(now) } static now() { return now } }
    try { const t = tableFor(sc); cache.set(sc.name, t); return t } finally { globalThis.Date = Real }
  }
}
