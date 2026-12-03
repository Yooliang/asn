// 啟動冒煙測試：用系統已裝的 Chrome／Edge 無頭模式，把 ui/ 每個入口頁真的載起來（假 Tauri），
// 等 Vue 掛上，收集 console 錯誤與未捕捉例外；任何一頁出錯或沒掛上就失敗（結束碼 1），並印出是哪一頁、錯誤原文。
//   npm run smoke:ui                       全部情境
//   npm run smoke:ui -- --only m-signed-in  只跑指定情境（逗號分隔）
//   --shard=i/N                            只跑第 i 片（共 N 片，依情境順序輪流分；i 從 1 起算）；--manifest 檔案  結束時把「實際跑了哪些情境」寫成 JSON（CI 彙總守門用）
//   --timeout 毫秒（每頁等掛上的上限，預設 15000）、--browser 路徑、--verbose（印被拒絕的未註冊指令）
// 只用 --headless；不下載瀏覽器；伺服器只綁 127.0.0.1。瀏覽器程序只關自己記下 PID 的那一棵。
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readDevToolsPort } from './devtools-port.mjs'
import { makeSmokeFiles, realInput } from './smoke-input.mjs'
import { mpaneWidenProbeSource, motionMedia, findBrowser, injectSource, mountCheckSource, makeStableTracker, pagerSettleSource, quietMsFor, settleSnapshotSource, waitUntil, probeKind, probeSource, parseSmokeArgs, pathOf, selectScenarios, shardScenarios, shotPath, tableFor } from './smoke-lib.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const ui = path.join(root, 'ui')
const fatal = m => { console.error(`冒煙測試無法執行：${m}`); process.exit(2) }

let opts, scenarios, allCount, browserPath
try { opts = parseSmokeArgs(process.argv.slice(2)); const selected = selectScenarios(opts.only); allCount = selected.length; scenarios = shardScenarios(selected, opts.shard); browserPath = findBrowser({ explicit: opts.browser }) } catch (e) { fatal(e.message) }

// ui/vendor 由 prep 產生（vue、DiceBear、更新記錄）；沒有就先產生，產不出來就清楚報錯
if (!fs.existsSync(path.join(ui, 'vendor', 'vue.global.prod.js'))) {
  console.log('ui/vendor 不存在，先執行 scripts/prep.mjs 產生…')
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'prep.mjs')], { cwd: root, stdio: 'inherit' })
  if (r.status !== 0) fatal('ui/vendor 產生失敗（多半是還沒 npm install）')
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' }
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x')
  if (u.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return }
  const f = path.join(ui, decodeURIComponent(u.pathname))
  if (!f.startsWith(ui) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return }
  res.writeHead(200, { 'content-type': `${MIME[path.extname(f)] ?? 'application/octet-stream'}; charset=utf-8` })
  res.end(fs.readFileSync(f))
})

let child = null
let profile = ''
const killTree = pid => {
  if (!pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
  else { try { process.kill(pid, 'SIGKILL') } catch { /* 已結束 */ } }
}
let cleaned = false
const cleanup = () => {
  if (cleaned) return
  cleaned = true
  killTree(child?.pid)
  try { server.close() } catch { /* 已關 */ }
  if (profile) { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* 暫存而已 */ } }
  try { fs.rmSync(SMOKE_FILES, { recursive: true, force: true }) } catch { /* 還沒建或已刪：暫存而已 */ }
}
process.on('exit', cleanup)
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { cleanup(); process.exit(130) })

const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---- 最小的 DevTools 連線 ----
const connect = url => new Promise((resolve, reject) => {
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
    on: h => handlers.add(h),
    close: () => { try { ws.close() } catch { /* 已關 */ } },
  })
})

// 選檔用的測試檔（#1497）：兩張正常的 1×1 PNG、一張壞掉的（內容不是圖）
const SMOKE_FILES = makeSmokeFiles('asn-smoke-files-')
// 等「選檔對話框打開」的回呼（choose 用；偵錯協定的 Page.fileChooserOpened 依序交給它們）
const chooserWaiters = []

const argText = a => a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : (a.description ?? a.type)

async function runScenario(cdp, sc, base) {
  const errors = []
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  const S = (m, p) => cdp.send(m, p, sessionId)
  cdp.on(d => {
    if (d.sessionId !== sessionId) return
    if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails; errors.push(`未捕捉例外：${x.exception?.description ?? x.text}`) }
    else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(`console.error：${d.params.args.map(argText).join(' ')}`)
    else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push(`瀏覽器錯誤：${d.params.entry.text} ${d.params.entry.url ?? ''}`.trim())
    // 探測要「真的」滑鼠或按鍵（不是在頁面裡造事件）：頁面呼叫 __smokeInput(JSON)，這裡用偵錯協定送真的輸入
    else if (d.method === 'Page.fileChooserOpened') { const w = chooserWaiters.shift(); if (w) w(d.params) }
    else if (d.method === 'Runtime.bindingCalled' && d.params.name === '__smokeInput') realInput(S, d.params.payload, { SMOKE_FILES, chooserWaiters }).catch(e => errors.push(`送真的輸入失敗：${e?.message ?? e}`))
  })
  await S('Runtime.addBinding', { name: '__smokeInput' })
  await S('Runtime.enable'); await S('Log.enable'); await S('Page.enable')
  await S('Emulation.setDeviceMetricsOverride', { width: sc.width ?? (sc.page.startsWith('m.html') ? 412 : 1100), height: sc.height ?? 800, deviceScaleFactor: 1, mobile: sc.page.startsWith('m.html') })
  // 情境帶 reducedMotion（#1592）：用偵錯協定把「減少動態」開起來，交替動畫停住、畫面固定，截圖才每次一樣
  // 沒帶的情境也要明確設成 no-preference，免得 runner 上的 Chrome 預設回報 reduce 讓動畫檢查全部讀到 none
  await S('Emulation.setEmulatedMedia', motionMedia(sc))
  await S('Page.addScriptToEvaluateOnNewDocument', { source: injectSource(tableFor(sc)) })
  await S('Page.navigate', { url: `${base}/${sc.page}` })
  const expr = mountCheckSource(sc.ready, pathOf(sc.page))
  const evalCheck = async () => { try { return (await S('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value ?? { ok: false, why: '頁面還沒就緒' } } catch { return { ok: false, why: '頁面還沒就緒' } } }
  const pollSnapshot = async () => { try { return (await S('Runtime.evaluate', { expression: settleSnapshotSource(), returnByValue: true })).result.value } catch { return null } }
  const deadline = Date.now() + opts.timeoutMs
  let check = await evalCheck()
  while (!check.ok && Date.now() < deadline) { await sleep(200); check = await evalCheck() }
  // 掛上後等版面穩定再留一小段靜默窗，讓首次渲染與啟動後的非同步例外跑完（#1974：取代每情境固定睡一秒）
  const settle = what => waitUntil({ scenario: sc.name, what, poll: pollSnapshot, isDone: makeStableTracker() })
  if (check.ok) {
    try { await settle('版面穩定（載入完成、字型就緒、連續三次量到相同）'); await sleep(quietMsFor(sc.name)); check = await evalCheck() } catch (e) { check = { ok: false, why: e.message } }
  }
  let probeWhy = ''
  if (check.ok && sc.probe) {
    try { const v = (await S('Runtime.evaluate', { expression: probeSource(sc.probe), awaitPromise: true, returnByValue: true })).result.value; if (!v?.ok) probeWhy = v?.why || '沒有回結果'; else if (v.why) console.log(`    量測 ${sc.name}：${v.why}`) } catch (e) { probeWhy = `執行失敗：${e.message}` }
  }
  // 情境帶 widen：探測完把視窗放寬到那個寬度，再確認自動收起沒有寫進設定（大頭貼欄恢復展開）
  if (check.ok && !probeWhy && sc.widen) {
    try {
      await S('Emulation.setDeviceMetricsOverride', { width: sc.widen, height: sc.height ?? 800, deviceScaleFactor: 1, mobile: false })
      const v = (await S('Runtime.evaluate', { expression: mpaneWidenProbeSource(), awaitPromise: true, returnByValue: true })).result.value
      if (!v?.ok) probeWhy = v?.why || '放寬後沒有回結果'
    } catch (e) { probeWhy = `放寬後執行失敗：${e.message}` }
    await S('Emulation.setDeviceMetricsOverride', { width: sc.width, height: sc.height ?? 800, deviceScaleFactor: 1, mobile: false })
    // 放寬後等版面穩定（#1974：取代固定睡 0.3 秒）；等不到就算這個情境失敗
    if (!probeWhy) { try { await settle('放寬視窗後版面穩定') } catch (e) { probeWhy = e.message } }
  }
  // 情境帶 shot（#374）：探測完存一張截圖（ASN_SMOKE_SHOTS 指定的資料夾，沒指定放暫存資料夾）；存不了只記一筆，不算失敗
  let shot = '', settleWhy = ''
  if (check.ok && sc.shot) {
    // 手機頁：等滑頁停下來再截（#1565），沒停下來算失敗
    try {
      const v = (await S('Runtime.evaluate', { expression: pagerSettleSource(), awaitPromise: true, returnByValue: true })).result.value
      if (!v?.ok) settleWhy = v?.why || '等滑頁停下來時沒有回結果'
    } catch (e) { settleWhy = `等滑頁停下來時執行失敗：${e.message}` }
    try {
      const { data } = await S('Page.captureScreenshot', { format: 'png' })
      shot = shotPath(sc.shot)
      fs.mkdirSync(path.dirname(shot), { recursive: true })
      fs.writeFileSync(shot, Buffer.from(data, 'base64'))
    } catch (e) { shot = ''; console.log(`    截圖存不了：${e.message}`) }
  }
  let missing = []
  try { missing = (await S('Runtime.evaluate', { expression: 'globalThis.__smokeMissing || []', returnByValue: true })).result.value ?? [] } catch { /* 頁面已離開 */ }
  // 有指定 ASN_SMOKE_SHOTS（CI 演練）時，失敗的情境補存一張 fail-情境名.png，方便看 runner 上畫面長怎樣
  if (process.env.ASN_SMOKE_SHOTS && !shot && (errors.length || !check.ok || probeWhy || settleWhy)) {
    try {
      const { data } = await S('Page.captureScreenshot', { format: 'png' })
      const f = shotPath(`fail-${sc.name}.png`)
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, Buffer.from(data, 'base64'))
    } catch { /* 存不了就算了，不影響判定 */ }
  }
  await cdp.send('Target.closeTarget', { targetId }).catch(() => {})
  const problems = [...errors]
  if (!check.ok) problems.unshift(`沒有掛上：${check.why}`)
  if (probeWhy) problems.push(`${probeKind(sc.probe)}：${probeWhy}`)
  if (settleWhy) problems.push(`截圖前：${settleWhy}`)
  return { problems, missing, shot }
}

let failed = 0
const ran = []   // 這一片實際跑過的情境名（含失敗的），結束時寫進清單
try {
  await new Promise((r, j) => { server.once('error', j); server.listen(0, '127.0.0.1', r) })
  const base = `http://127.0.0.1:${server.address().port}`
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-smoke-'))
  child = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  let browserErr = ''
  child.stderr?.on('data', d => { browserErr = (browserErr + d).slice(-2000) })
  child.on('error', e => fatal(`瀏覽器啟動失敗：${e.message}`))
  console.log(`冒煙測試：瀏覽器 ${browserPath}（PID ${child.pid}），伺服器 ${base}`)
  const portFile = path.join(profile, 'DevToolsActivePort')
  // 機器忙時（CI）15 秒不夠；瀏覽器提早結束就不用等滿，並把結束碼和最後的錯誤訊息印出來（#752）
  for (let i = 0; i < 400 && !fs.existsSync(portFile) && child.exitCode === null && child.signalCode === null; i++) await sleep(150)
  if (!fs.existsSync(portFile)) throw new Error(`瀏覽器沒有開出偵錯連線（無頭模式啟動失敗；結束碼 ${child.exitCode}、訊號 ${child.signalCode}）${browserErr ? `：${browserErr.slice(-500)}` : ''}`)
  const { port, wsPath } = await readDevToolsPort(portFile)   // #1954：剛建檔可能還鎖著（EBUSY）或沒寫完，短輪詢重試
  const cdp = await connect(`ws://127.0.0.1:${port}${wsPath}`)
  for (const sc of scenarios) {
    const t0 = Date.now()
    let r
    ran.push(sc.name)
    try { r = await runScenario(cdp, sc, base) } catch (e) { r = { problems: [`測試程序出錯：${e.message}`], missing: [] } }
    const sec = ((Date.now() - t0) / 1000).toFixed(1)
    if (r.problems.length) {
      failed++
      console.error(`✗ ${sc.name}（${sc.page}）失敗 ${sec}s`)
      for (const p of r.problems) console.error(`    ${p}`)
    } else console.log(`✓ ${sc.name}（${sc.page}）${sec}s`)
    if (r.shot) console.log(`    截圖：${r.shot}`)
    if (opts.verbose && r.missing.length) console.log(`    被拒絕的未註冊指令：${[...new Set(r.missing)].join('、')}`)
  }
  cdp.close()
} catch (e) {
  console.error(`冒煙測試出錯：${e.message}`)
  failed = failed || 1
} finally {
  cleanup()
}
// 清單：片號、總片數、全部情境數、本片實際跑的情境名。沒有走到這裡（程序被砍、崩潰）就不會有檔，彙總守門會把那一片算成沒回報
if (opts.manifest) {
  try {
    fs.mkdirSync(path.dirname(path.resolve(opts.manifest)), { recursive: true })
    fs.writeFileSync(opts.manifest, JSON.stringify({ shard: opts.shard?.index ?? 1, of: opts.shard?.count ?? 1, total: allCount, names: ran }, null, 2))
  } catch (e) { console.error(`清單寫不出來：${e.message}`); failed = failed || 1 }
}
if (opts.shard) console.log(`第 ${opts.shard.index}/${opts.shard.count} 片：跑了 ${ran.length} 個情境（全部共 ${allCount} 個）`)
console.log(failed ? `冒煙測試失敗：${failed} 個情境有問題` : `冒煙測試通過：${scenarios.length} 個情境`)
process.exit(failed ? 1 : 0)
