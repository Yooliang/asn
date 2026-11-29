// 自動發佈常駐程式的「活著嗎」機制（#2436）：心跳、收到結束訊號先寫告警、巡檢（--check-alive）。
// 背景：常駐程式被主控台關閉事件打死（結束碼 0xC000013A）後停了 3 小時沒人知道。
// 防線分三層：
//   1. 啟動時不掛主控台（auto_publish.mjs 的 startDaemon），收不到關閉事件；
//   2. 仍收到結束訊號時，先寫 daemon-stopped 告警再結束；
//   3. 被 /F 強砍時程式來不及寫任何東西，靠排程每 10 分鐘跑 --check-alive：pid 不在或心跳過期就寫告警並重啟。
// 群組通知由 ASN 電腦版讀告警檔代寄（#2440），這裡不貼群組。告警文案一律是固定句，不放任何子程序或檔案裡的原文。
import path from 'node:path'
import { makeAlerts, alertPathOf, pidFileOf, parseLock, atomicWrite } from './auto_publish.mjs'
import { STALE_MS } from './auto_publish_core.mjs'

export const HEARTBEAT_FILE = 'auto-publish.heartbeat'
export const HEARTBEAT_STALE_MS = 10 * 60 * 1000
// 「巡檢剛重啟過、還沒確認它活著」的標記；巡檢看到常駐程式在跑就刪
export const RESTART_MARKER_FILE = 'auto-publish.restart'
export const restartMarkerPathOf = (opts) => path.join(path.dirname(opts.state), RESTART_MARKER_FILE)
// 啟動後等這麼久再確認新程序還活著
export const STARTUP_SETTLE_MS = 4000
export const heartbeatPathOf =(opts) => path.join(path.dirname(opts.state), HEARTBEAT_FILE)

export const DEAD_MESSAGE = '自動發佈常駐程式沒有在執行，已嘗試重新啟動；請確認它有起來，並查 log 看為什麼停止'
export const STUCK_MESSAGE = '自動發佈常駐程式還在，但超過 10 分鐘沒有動靜（可能卡住），請查 log；確定卡死時只停它自己的 pid 再由巡檢拉起'
export const START_FAILED_MESSAGE = '自動發佈常駐程式沒有在執行，而且重新啟動失敗，請人工處理'
export const stoppedMessage = (sig, atIso) => `自動發佈常駐程式收到 ${sig} 訊號而結束（${atIso}）`

// 心跳：內容是毫秒時間戳。每輪開頭寫一次（子程序執行期間事件迴圈是卡住的，所以發佈中的長時間無心跳由巡檢另外判斷）
export function writeHeartbeat(opts, deps) {
  try { atomicWrite(deps, heartbeatPathOf(opts), String(deps.now())) } catch (e) { deps.log(`寫心跳檔失敗（不影響發版）：${e.message}`) }
}

// 收到結束訊號：先寫 daemon-stopped 告警（時間、訊號）再結束。proc 只要有 on、exit 兩個方法（測試用假的）
export function handleStopSignal(sig, opts, deps, proc = process) {
  try {
    makeAlerts(opts, deps).raise('daemon-stopped', sig, stoppedMessage(sig, new Date(deps.now()).toISOString()))
    deps.log(`收到 ${sig} 訊號，已寫 daemon-stopped 告警，常駐程式結束`)
  } catch { /* 寫不成也要結束，不能卡在這裡 */ }
  proc.exit(0)
}

export const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']
export function installStopHandlers(opts, deps, proc = process) {
  for (const sig of STOP_SIGNALS) proc.on(sig, () => handleStopSignal(sig, opts, deps, proc))
}

const readJson = (deps, p) => { try { return JSON.parse(deps.readFile(p)) } catch { return null } }

// 同一個類別已經是 active 就不再重貼群組（不看原因：stuck 與 not-running 交替也只貼一次；告警檔自己會累計次數）。
// 恢復正常（標成 resolved）之後再出事才會重新貼
const alreadyAlerted = (opts, deps, cause) => readJson(deps, alertPathOf(opts))?.alerts?.[cause]?.status === 'active'

// 常駐程式是不是活著：pid 檔裡的 pid 還在、而且命令列確實是 auto_publish（查不到命令列時保守當作活著）
function daemonPid(opts, deps) {
  let pid = NaN
  try { pid = parseLock(deps.readFile(pidFileOf(opts))).pid } catch { /* 沒有 pid 檔＝沒在跑 */ }
  if (!Number.isFinite(pid) || !deps.pidAlive(pid)) return null
  const who = typeof deps.isAutoPublish === 'function' ? deps.isAutoPublish(pid) : true
  return who === false ? null : pid
}

// 發佈子程序執行中（state 的 inflight 還沒超過 STALE_MS）：事件迴圈被 spawnSync 卡住，心跳不會更新，不算卡住
// inflight 記的 pid 也要還活著，否則是程式當掉留下的標記，不能拿來免告警
function publishInFlight(opts, deps) {
  const inf = readJson(deps, opts.state)?.inflight
  const started = Date.parse(inf?.startedAt)
  return Number.isFinite(started) && deps.now() - started <= STALE_MS && Number.isFinite(inf?.pid) && deps.pidAlive(inf.pid)
}

// 巡檢；回 { code, outcome, msg }
// outcome：alive（正常）、busy（發佈中、心跳沒更新但正常）、stuck（pid 在但心跳過期，只告警不動它）、
//          restarted（沒在跑，已告警並重新啟動）、start-failed（沒在跑，重啟失敗）
export function checkAlive(opts, deps) {
  const alerts = makeAlerts(opts, deps)
  // 巡檢只寫告警檔與 log；群組通知由 ASN 電腦版讀告警檔代寄（#2440），這裡不再自己貼群組
  const notify = (cause, reason, message) => {
    const first = !alreadyAlerted(opts, deps, cause)
    alerts.raise(cause, reason, message)
    if (first) deps.log(`巡檢告警（${cause}／${reason}）：${message}`)
  }

  const markerPath = restartMarkerPathOf(opts)
  const hasMarker = () => deps.exists(markerPath)
  const clearMarker = () => { try { if (hasMarker()) deps.unlink(markerPath) } catch { /* 刪不掉不影響 */ } }

  const pid = daemonPid(opts, deps)
  if (pid !== null) {
    // 常駐程式在跑：上一次重啟成功站住了，清掉「剛重啟過」的標記
    clearMarker()
    let hb = NaN
    try { hb = Number(deps.readFile(heartbeatPathOf(opts))) } catch { /* 沒有心跳檔＝沒有心跳 */ }
    const now = deps.now()
    // 心跳時間在未來（時鐘被調、檔案被改）不可信，當成無效
    const future = Number.isFinite(hb) && hb > now
    const fresh = Number.isFinite(hb) && !future && now - hb <= HEARTBEAT_STALE_MS
    if (fresh) {
      alerts.resolve('daemon-dead')
      alerts.resolve('daemon-start-failed')
      return { code: 0, outcome: 'alive', msg: `常駐程式在跑（pid ${pid}）` }
    }
    if (!future && publishInFlight(opts, deps)) return { code: 0, outcome: 'busy', msg: `常駐程式在跑（pid ${pid}），正在發佈，心跳沒更新屬正常` }
    notify('daemon-dead', future ? 'heartbeat-invalid' : 'heartbeat-stale', STUCK_MESSAGE)
    deps.log(`巡檢：pid ${pid} 還在但心跳${future ? '時間在未來（無效）' : '超過 10 分鐘沒更新'}`)
    // 只告警：回 0，免得排程把它當失敗而重跑
    return { code: 0, outcome: 'stuck', msg: STUCK_MESSAGE }
  }

  // daemon-stopped 還是 active＝上一次是收到結束訊號才停的，那一筆告警已經代表這次停機；
  // 不再另寫 daemon-dead，免得同一次停機通知兩則（#2440）。被 /F 強砍沒有 daemon-stopped，照舊由 daemon-dead 負責
  if (readJson(deps, alertPathOf(opts))?.alerts?.['daemon-stopped']?.status === 'active') {
    deps.log('巡檢：常駐程式不在，但 daemon-stopped 告警仍有效（上一次是收到結束訊號而停），不另寫 daemon-dead')
  } else {
    notify('daemon-dead', 'not-running', DEAD_MESSAGE)
  }
  // 上一次巡檢重啟過、之後一直沒看到它活著（標記還在），這次又不在：重啟沒有成功，升成 daemon-start-failed
  const retry = hasMarker()
  if (retry) {
    deps.log('巡檢：上一次重啟之後常駐程式仍然沒有在跑（連續兩次起不來），原因請看 log 裡常駐程式自己寫的「啟動失敗」')
    notify('daemon-start-failed', 'start-failed', START_FAILED_MESSAGE)
  }
  deps.log('巡檢：找不到執行中的自動發佈常駐程式，重新啟動')
  try {
    const started = deps.startDaemon(opts)
    deps.log(`巡檢：已啟動常駐程式（pid ${started ?? '未知'}）`)
    try { atomicWrite(deps, markerPath, String(deps.now())) } catch (e) { deps.log(`寫重啟標記失敗：${e.message}`) }
    // 等幾秒再看一眼：程序當場就結束（啟動檢查沒過、缺相依、語法錯）就不用等下一次巡檢
    if (typeof deps.waitMs === 'function' && Number.isFinite(started)) {
      deps.waitMs(STARTUP_SETTLE_MS)
      if (!deps.pidAlive(started)) {
        deps.log(`巡檢：新啟動的常駐程式（pid ${started}）幾秒內就結束了`)
        notify('daemon-start-failed', 'start-failed', START_FAILED_MESSAGE)
        return { code: 1, outcome: 'start-failed', msg: START_FAILED_MESSAGE }
      }
    }
    return { code: 0, outcome: 'restarted', msg: `${DEAD_MESSAGE}（新 pid ${started ?? '未知'}）` }
  } catch (e) {
    deps.log(`巡檢：啟動常駐程式失敗：${e.message}`)
    notify('daemon-start-failed', 'start-failed', START_FAILED_MESSAGE)
    return { code: 1, outcome: 'start-failed', msg: START_FAILED_MESSAGE }
  }
}
