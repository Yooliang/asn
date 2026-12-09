// 無頭瀏覽器腳本（smoke-ui、ui-shots、hit-targets、settings-effects）共用的小零件：
// 靜態伺服器、啟動瀏覽器、關瀏覽器、收尾清理、最小的 DevTools 連線、開頁與關頁、評估結果的取值、等頁面掛上的檢查、固定時間的假後台表。
// 這四支都是直接執行的腳本（import 會直接跑起來），共用的放這裡；這支只放「不會自己動作」的函式。
// 不要 import smoke-lib.mjs：它載入探測檔時會等探測檔載完，繞回來會互相等待（見 smoke-registry.mjs 的說明）。
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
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

// ---- 啟動無頭瀏覽器 ----
// 回傳 { child, ready }：child 是瀏覽器行程（呼叫端要記下它的 PID 好收尾）；ready 在偵錯連線檔出現並讀好時給 { port, wsPath }。
// 四支腳本的差異用參數帶：
//   fixedScale：加 --force-device-scale-factor=1、--font-render-hinting=none（截圖與量測要固定縮放與字型微調；smoke-ui 不加）
//   detailed：smoke-ui、ui-shots 要的完整版——藏視窗（windowsHide）、記下瀏覽器 stderr 最後 2000 字、行程被訊號結束也不再等、
//             失敗訊息帶結束碼／訊號／stderr（#752）；不開時（hit-targets、settings-effects）只看結束碼，失敗訊息只有一句
//   exitNote：detailed 失敗訊息裡「（」後面、結束碼前的補充說明（smoke-ui 是「無頭模式啟動失敗；」）
// fatal：瀏覽器行程本身啟動不起來（找不到執行檔之類）時，呼叫端的「無法執行」處理
// #3261 實驗：ASN_SHOTS_FIX（逗號分隔：raf、canvas、srgb、aa；預設空＝行為不變）。canvas／srgb／aa 是額外的 Chrome 參數，只在 fixedScale（截圖與量測）時加
export const shotFixes = (env = process.env) => new Set(String(env.ASN_SHOTS_FIX ?? '').split(',').map(x => x.trim()).filter(Boolean))
export const fixChromeArgs = (env = process.env) => {
  const f = shotFixes(env)
  return [...(f.has('canvas') ? ['--disable-accelerated-2d-canvas'] : []), ...(f.has('srgb') ? ['--force-color-profile=srgb'] : []),
    ...(f.has('aa') ? ['--disable-lcd-text', '--disable-font-subpixel-positioning'] : [])]
}
export function launchBrowser({ browserPath, profile, fatal, fixedScale = false, detailed = false, exitNote = '' }) {
  const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    ...(fixedScale ? ['--force-device-scale-factor=1', '--font-render-hinting=none', ...fixChromeArgs()] : []),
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
  else { try { process.kill(pid, 'SIGKILL') } catch { /* 已結束 */ } }
}

// 收尾：關瀏覽器那一棵、關靜態伺服器、刪瀏覽器的暫存設定資料夾與測試檔資料夾；只做一次。
// 程式結束與 SIGINT／SIGTERM 時自動呼叫，回傳的函式也讓腳本在 finally 裡自己叫。
// child、profile 在腳本裡是之後才指定的變數，所以用函式取（pid、profile）；files 回傳要刪的資料夾陣列（還沒建好時取值丟錯也沒關係，當作沒有）
export const installCleanup = ({ pid, profile, servers = [], files = () => [] }) => {
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    killTree(pid())   // 只關自己啟動並記下 PID 的那一棵
    for (const s of servers) { try { s.close() } catch { /* 已關 */ } }
    const dir = profile()
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* 暫存而已 */ } }
    try { for (const f of files()) fs.rmSync(f, { recursive: true, force: true }) } catch { /* 還沒建或已刪：暫存而已 */ }
  }
  process.on('exit', cleanup)
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { cleanup(); process.exit(130) })
  return cleanup
}

// 一次「伺服器＋瀏覽器」的生命週期（smoke-ui、ui-shots、hit-targets、settings-effects 共用）。
// dirs＝要各開一台靜態伺服器的 ui 資料夾（每份一台，依序對應 body 收到的網址）；files＝要在收尾時一併刪掉的暫存檔。
// run 做完整的主流程：伺服器開在隨機埠 → 起瀏覽器並接上偵錯連線 → body(cdp, 各伺服器網址) → 關連線；
// 中間任何一步丟錯都交給 onError(e)；不論成敗，最後都只關自己記下 PID 的那一棵瀏覽器、自己建的暫存資料夾與伺服器。
// tmpPrefix＝暫存資料夾名稱開頭；launch＝launchBrowser 的其餘選項；
// onLaunch(child, 各伺服器網址)＝瀏覽器行程起來、還沒等到偵錯連線時叫一次（要印 PID 的腳本用）；pid()＝目前那棵瀏覽器的 PID
export const makeBrowserSession = ({ dirs, files = () => [] }) => {
  const servers = dirs.map(makeStaticServer)
  let child = null, profile = ''
  const cleanup = installCleanup({ pid: () => child?.pid, profile: () => profile, servers, files })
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

// ---- 最小的 DevTools 連線（on 回傳取消訂閱的函式）----
export const connect = url => new Promise((resolve, reject) => {
  const ws = new WebSocket(url)
  let seq = 0
  const pending = new Map(), handlers = new Set()
  ws.onmessage = m => {
    const d = JSON.parse(m.data)
    if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.reject(new Error(d.error.message)) : p.resolve(d.result) } else for (const h of handlers) h(d)
  }
  ws.onerror = () => reject(new Error('連不上瀏覽器的偵錯連線'))
  ws.onopen = () => resolve({
    send: (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params, sessionId })) }),
    on: h => { handlers.add(h); return () => handlers.delete(h) },
    close: () => { try { ws.close() } catch { /* 已關 */ } },
  })
})

// 開一個空白分頁並接上，回傳 { targetId, sessionId, S }（S＝送給這一頁的 send）；用完呼叫 closeTarget
export const openTarget = async cdp => {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  return { targetId, sessionId, S: (m, p) => cdp.send(m, p, sessionId) }
}
export const closeTarget = (cdp, targetId) => cdp.send('Target.closeTarget', { targetId }).catch(() => {})

// 固定時區（台北）與「減少動態」：截圖、量測、紀錄每次才一樣（ui-shots、hit-targets、settings-effects）
export const emulateReproducible = async S => {
  await S('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Taipei' })
  await S('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
}

// 在頁面裡算一個運算式，回傳它的值（S＝這一頁的 send）
export const evalValue = async (S, expression, awaitPromise = false) => (await S('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })).result.value
// 截目前這一頁，回傳 PNG 的 Buffer
export const capturePng = async S => Buffer.from((await S('Page.captureScreenshot', { format: 'png' })).data, 'base64')

// 「頁面掛上了沒」的檢查：回傳一個每次重量的函式，結果 { ok, why }；量不到（頁面還沒就緒、評估丟錯）一律當沒掛上
export const makeMountCheck = (S, expr) => async () => { try { return (await evalValue(S, expr)) ?? { ok: false, why: '頁面還沒就緒' } } catch { return { ok: false, why: '頁面還沒就緒' } } }

// 等頁面掛上：check 是 makeMountCheck 的函式；每 pollMs（預設 200）毫秒量一次、最多等 timeoutMs，
// 回傳最後一次量到的 { ok, why }，另帶 waitedMs（實際等了多久）與 stalledMs（等的期間測試行程自己停掉的毫秒）。
// #2744：stalledMs 選項是「回傳測試行程累計停頓毫秒」的函式（見 stall-watch.mjs）；等的期間新增的停頓不算進 timeoutMs（期限順延同樣毫秒）。
// 沒傳、或沒有停頓時，期限與原本逐位元相同。now、nap 可注入（測試用假時鐘）
// 判逾時前先 nap(0) 讓停頓計時器跑一次再判：停頓若剛好發生在最後一次量測的等待裡，計時器要等這一輪處理完才輪得到，額度還沒入帳就判逾時會誤判；
// 沒有停頓時 nap(0) 不推進時間（假時鐘）、也不多量一次，次數與結束時間不變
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
