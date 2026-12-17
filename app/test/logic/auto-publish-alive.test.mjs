// 自動發佈常駐程式「活著嗎」機制的回歸測試（#2436）：結束訊號先寫告警、巡檢（--check-alive）、心跳、不掛主控台啟動。
// 全用假環境（記憶體裡的檔案），不碰真的 %LOCALAPPDATA%。
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { parseArgs, makeAlerts, ALERT_CAUSES, realDeps, runDaemon, runMain, isAutoPublishCmdline } from '../../../release/auto_publish.mjs'
import { startViaWmi, buildCommandLine, WMI_START_SCRIPT, WMI_ENV_CMDLINE, WMI_ENV_CWD } from '../../../release/auto_publish_start.mjs'
import { checkAlive, handleStopSignal, installStopHandlers, writeHeartbeat, heartbeatPathOf, HEARTBEAT_STALE_MS, DEAD_MESSAGE, STUCK_MESSAGE, STOP_SIGNALS } from '../../../release/auto_publish_alive.mjs'
import { env, STATE, ALERT, alertOf, lk, T0, opts, seededState } from '../helpers/auto-publish-env.mjs'

const PID_FILE = path.join(path.dirname(STATE), 'auto-publish.pid')
const HB = heartbeatPathOf({ state: STATE })

// 巡檢用的假環境：多一個 startDaemon，記錄被呼叫幾次；pid 檔與心跳由各測試自己放
function aliveEnv({ pid = 7000, alive = [], hb = null, files = {}, started = 7001, startThrows = false } = {}) {
  const f = { ...files }
  if (pid !== null) f[PID_FILE] = lk(pid)
  const e = env({ files: f, alive })
  if (hb !== null) e.fsMap.set(HB, String(hb))
  e.starts = []
  e.deps.isAutoPublish = () => true
  e.deps.startDaemon = (o) => { if (startThrows) throw new Error('spawn 失敗'); e.starts.push(o); return started }
  return e
}

// ---- 結束訊號：先寫告警再結束

test('收到 SIGINT：先寫 daemon-stopped 告警（含訊號與時間），再結束', () => {
  const e = env()
  const exits = []
  const order = []
  const proc = { on() {}, exit: (c) => { order.push(e.fsMap.has(ALERT) ? 'alert-first' : 'no-alert'); exits.push(c) } }
  handleStopSignal('SIGINT', opts, e.deps, proc)
  assert.deepEqual(exits, [0])
  assert.deepEqual(order, ['alert-first'], '告警要在結束之前就寫好')
  const a = alertOf(e).alerts['daemon-stopped']
  assert.equal(a.status, 'active')
  assert.equal(a.reason, 'SIGINT')
  assert.match(a.message, /SIGINT/)
  assert.match(a.message, new RegExp(new Date(T0).toISOString()))
})

test('installStopHandlers：每種結束訊號（含主控台關閉的 SIGHUP、SIGBREAK）都掛上處理，觸發後寫告警並結束', () => {
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) assert.ok(STOP_SIGNALS.includes(sig), `少了 ${sig}`)
  for (const sig of STOP_SIGNALS) {
    const e = env()
    const proc = new EventEmitter()
    const exits = []
    proc.exit = (c) => exits.push(c)
    installStopHandlers(opts, e.deps, proc)
    proc.emit(sig)
    assert.deepEqual(exits, [0], sig)
    assert.equal(alertOf(e).alerts['daemon-stopped'].reason, sig)
  }
})

test('告警寫不成也要結束，不卡在結束訊號裡', () => {
  const e = env()
  e.deps.writeFile = () => { throw new Error('磁碟滿了') }
  const exits = []
  handleStopSignal('SIGTERM', opts, e.deps, { exit: (c) => exits.push(c) })
  assert.deepEqual(exits, [0])
})

// ---- 心跳

test('writeHeartbeat：寫進與 state 同資料夾的心跳檔，內容是毫秒時間戳', () => {
  const e = env()
  writeHeartbeat(opts, e.deps)
  assert.equal(path.dirname(HB), path.dirname(path.join(STATE)))
  assert.equal(e.fsMap.get(HB), String(T0))
})

// ---- 巡檢

test('巡檢：pid 在、心跳新鮮 → 什麼都不做（不寫告警、不貼群組、不啟動）', () => {
  const e = aliveEnv({ alive: [7000], hb: T0 - 60_000 })
  const r = checkAlive(opts, e.deps)
  assert.equal(r.outcome, 'alive')
  assert.equal(r.code, 0)
  assert.equal(e.starts.length, 0)
  assert.equal(e.calls.posts.length, 0)
  assert.equal(e.fsMap.has(ALERT), false)
})

test('巡檢：pid 檔指到的程序不在 → 寫 daemon-dead 告警、貼群組、重新啟動', () => {
  const e = aliveEnv({ alive: [], hb: T0 - 60_000 })
  const r = checkAlive(opts, e.deps)
  assert.equal(r.outcome, 'restarted')
  const a = alertOf(e).alerts['daemon-dead']
  assert.equal(a.status, 'active')
  assert.equal(a.reason, 'not-running')
  assert.equal(a.message, DEAD_MESSAGE)
  assert.deepEqual(e.calls.posts, [], '巡檢不自己貼群組，由電腦版讀告警檔代寄（#2440）')
  assert.equal(e.starts.length, 1)
  assert.equal(e.starts[0].state, STATE)
})

test('巡檢：完全沒有 pid 檔（從沒跑過、或被清掉）也算沒在跑', () => {
  const e = aliveEnv({ pid: null })
  assert.equal(checkAlive(opts, e.deps).outcome, 'restarted')
  assert.equal(alertOf(e).alerts['daemon-dead'].status, 'active')
})

test('巡檢：pid 被別的程式重用（命令列不是 auto_publish）→ 當成沒在跑', () => {
  const e = aliveEnv({ alive: [7000], hb: T0 })
  e.deps.isAutoPublish = () => false
  assert.equal(checkAlive(opts, e.deps).outcome, 'restarted')
})

test('巡檢：pid 在但心跳超過 10 分鐘 → 寫告警、貼群組，但不重啟（它還活著）', () => {
  const e = aliveEnv({ alive: [7000], hb: T0 - HEARTBEAT_STALE_MS - 1000 })
  const r = checkAlive(opts, e.deps)
  assert.equal(r.outcome, 'stuck')
  assert.equal(r.code, 0, '只告警：回非 0 會讓排程以為失敗而重跑')
  const a = alertOf(e).alerts['daemon-dead']
  assert.equal(a.reason, 'heartbeat-stale')
  assert.equal(a.message, STUCK_MESSAGE)
  assert.deepEqual(e.calls.posts, [])
  assert.equal(e.starts.length, 0)
})

test('巡檢：pid 在、心跳在 10 分鐘內邊界 → 不動作', () => {
  const e = aliveEnv({ alive: [7000], hb: T0 - HEARTBEAT_STALE_MS })
  assert.equal(checkAlive(opts, e.deps).outcome, 'alive')
})

test('巡檢：pid 在、沒有心跳檔 → 當成心跳過期（舊版程式或剛升級）', () => {
  const e = aliveEnv({ alive: [7000] })
  assert.equal(checkAlive(opts, e.deps).outcome, 'stuck')
})

test('巡檢：發佈子程序執行中（state 有 inflight 且未逾時）心跳沒更新是正常的，不告警', () => {
  const inflight = { key: 'desktop@0.2.99', step: 'publish', startedAt: new Date(T0 - 30 * 60_000).toISOString(), pid: 7000, platform: 'desktop', tag: 'v0.2.99', runId: '1' }
  const e = aliveEnv({ alive: [7000], hb: T0 - 30 * 60_000, files: { [STATE]: JSON.stringify(seededState({ inflight })) } })
  const r = checkAlive(opts, e.deps)
  assert.equal(r.outcome, 'busy')
  assert.equal(e.fsMap.has(ALERT), false)
})

test('巡檢：inflight 已經超過 2 小時不再算發佈中 → 照樣告警', () => {
  const inflight = { key: 'desktop@0.2.99', step: 'publish', startedAt: new Date(T0 - 3 * 3600_000).toISOString(), pid: 7000, platform: 'desktop', tag: 'v0.2.99', runId: '1' }
  const e = aliveEnv({ alive: [7000], hb: T0 - 3 * 3600_000, files: { [STATE]: JSON.stringify(seededState({ inflight })) } })
  assert.equal(checkAlive(opts, e.deps).outcome, 'stuck')
})

test('巡檢：同一原因連續巡檢不重複貼群組，告警次數累加；恢復後標成已恢復', () => {
  const e = aliveEnv({ alive: [] })
  checkAlive(opts, e.deps)
  checkAlive(opts, e.deps)
  // 第二次仍沒在跑是「連續兩次起不來」，另升成 daemon-start-failed；兩者都只寫告警檔，不貼群組
  assert.equal(e.calls.posts.length, 0)
  assert.equal(alertOf(e).alerts['daemon-start-failed'].status, 'active')
  assert.equal(alertOf(e).alerts['daemon-dead'].count, 2)
  // 程式被拉起來、心跳也新鮮了
  e.deps.pidAlive = (p) => p === 7000
  e.fsMap.set(HB, String(T0))
  assert.equal(checkAlive(opts, e.deps).outcome, 'alive')
  assert.equal(alertOf(e).alerts['daemon-dead'].status, 'resolved')
})

test('巡檢：告警只寫檔與 log，完全不呼叫 asn-cli（群組由電腦版代寄，#2440）；仍然重啟', () => {
  const e = aliveEnv({ alive: [] })
  let cliCalls = 0
  e.deps.asnCli = () => { cliCalls++; return { status: 0, stdout: '', stderr: '' } }
  const r = checkAlive(opts, e.deps)
  assert.equal(r.outcome, 'restarted')
  assert.equal(cliCalls, 0, '巡檢不能自己貼群組')
  assert.ok(e.calls.logs.some((l) => l.includes(DEAD_MESSAGE)), '告警原文要進 log')
  assert.equal(alertOf(e).alerts['daemon-dead'].status, 'active')
  assert.equal(alertOf(e).alerts['post-failed'], undefined)
})

test('巡檢：有 --room 或沒有 --room 結果相同，都不貼群組', () => {
  const e = aliveEnv({ alive: [] })
  checkAlive({ ...opts, room: null }, e.deps)
  assert.equal(e.calls.posts.length, 0)
  assert.equal(alertOf(e).alerts['daemon-dead'].status, 'active')
})

test('巡檢：daemon-stopped 仍是 active（收到結束訊號停的）→ 不另寫 daemon-dead，仍然重啟', () => {
  const e = aliveEnv({ alive: [] })
  handleStopSignal('SIGTERM', opts, e.deps, { exit() {} })
  const r = checkAlive(opts, e.deps)
  assert.equal(r.outcome, 'restarted')
  assert.equal(e.starts.length, 1, '照舊拉起來')
  assert.equal(alertOf(e).alerts['daemon-dead'], undefined, '同一次停機不能再多一筆 daemon-dead')
  assert.equal(alertOf(e).alerts['daemon-stopped'].status, 'active')
})

test('巡檢：daemon-stopped 已恢復（resolved）後又沒在跑 → 照舊寫 daemon-dead', () => {
  const e = aliveEnv({ alive: [] })
  handleStopSignal('SIGTERM', opts, e.deps, { exit() {} })
  makeAlerts(opts, e.deps).resolve('daemon-stopped')
  checkAlive(opts, e.deps)
  assert.equal(alertOf(e).alerts['daemon-dead'].reason, 'not-running')
})

test('巡檢：daemon-stopped active 時重啟失敗 → 仍寫 daemon-start-failed（只省掉 daemon-dead）', () => {
  const e = aliveEnv({ alive: [], startThrows: true })
  handleStopSignal('SIGTERM', opts, e.deps, { exit() {} })
  checkAlive(opts, e.deps)
  assert.equal(alertOf(e).alerts['daemon-dead'], undefined)
  assert.equal(alertOf(e).alerts['daemon-start-failed'].status, 'active')
})

test('常駐程式站穩後把 daemon-stopped 標成已恢復，再次同訊號停機是新的一件（firstAt 變新）', async () => {
  const e = env()
  handleStopSignal('SIGTERM', opts, e.deps, { exit() {} })
  const first = alertOf(e).alerts['daemon-stopped'].firstAt
  e.clock.t += 60_000
  await runDaemon({ ...opts, interval: 120, once: false }, e.deps, { proc: new EventEmitter(), rounds: 1, sleep: async () => {} })
  assert.equal(alertOf(e).alerts['daemon-stopped'].status, 'resolved')
  e.clock.t += 60_000
  handleStopSignal('SIGTERM', opts, e.deps, { exit() {} })
  const again = alertOf(e).alerts['daemon-stopped']
  assert.equal(again.status, 'active')
  assert.equal(again.count, 1)
  assert.notEqual(again.firstAt, first)
})

test('拿不到單例鎖（已有另一支在跑）時，不動 daemon-stopped', async () => {
  const e = env({ files: { [PID_FILE]: lk(7000) }, alive: [7000] })
  e.deps.isAutoPublish = () => true
  handleStopSignal('SIGTERM', opts, e.deps, { exit() {} })
  await runDaemon({ ...opts, interval: 120, once: false }, e.deps, { proc: new EventEmitter(), rounds: 1 })
  assert.equal(alertOf(e).alerts['daemon-stopped'].status, 'active')
})

test('巡檢：重啟失敗 → 另記 daemon-start-failed 告警（也貼群組）並回非 0', () => {
  const e = aliveEnv({ alive: [], startThrows: true })
  const r = checkAlive(opts, e.deps)
  assert.equal(r.outcome, 'start-failed')
  assert.equal(r.code, 1)
  assert.equal(alertOf(e).alerts['daemon-start-failed'].reason, 'start-failed')
  assert.equal(alertOf(e).alerts['daemon-dead'].reason, 'not-running', '起不來不能把原本的告警原因蓋掉')
  assert.equal(e.calls.posts.length, 0)
})

test('巡檢：起不來而且連續巡檢 4 次 → 不貼群組，告警次數累加', () => {
  const e = aliveEnv({ alive: [], startThrows: true })
  for (let i = 0; i < 4; i++) { checkAlive(opts, e.deps); e.clock.t += 10 * 60_000 }
  assert.equal(e.calls.posts.length, 0)
  assert.equal(alertOf(e).alerts['daemon-start-failed'].count, 4)
})

test('巡檢：卡住與沒在跑交替出現 → 同一類別 log 只記一次、不貼群組', () => {
  const e = aliveEnv({ alive: [7000], hb: T0 - HEARTBEAT_STALE_MS - 1000 })
  checkAlive(opts, e.deps) // stuck
  e.deps.pidAlive = () => false
  checkAlive(opts, e.deps) // not-running
  e.deps.pidAlive = (p) => p === 7000
  checkAlive(opts, e.deps) // stuck
  assert.equal(e.calls.posts.length, 0)
  assert.equal(e.calls.logs.filter((l) => l.startsWith('巡檢告警（daemon-dead')).length, 1)
})

test('巡檢：恢復正常後再出事，告警重新記一次 log（仍不貼群組）', () => {
  const e = aliveEnv({ alive: [], startThrows: true })
  checkAlive(opts, e.deps)
  assert.equal(e.calls.posts.length, 0)
  e.deps.pidAlive = (p) => p === 7000
  e.fsMap.set(HB, String(T0))
  assert.equal(checkAlive(opts, e.deps).outcome, 'alive')
  assert.equal(alertOf(e).alerts['daemon-start-failed'].status, 'resolved')
  e.deps.pidAlive = () => false
  checkAlive(opts, e.deps)
  assert.equal(e.calls.posts.length, 0)
  assert.equal(e.calls.logs.filter((l) => l.startsWith('巡檢告警（daemon-start-failed')).length, 2, '恢復後再出事是新的一件')
})

test('巡檢：心跳時間在未來 → 無效，當成不正常（不算新鮮）', () => {
  const e = aliveEnv({ alive: [7000], hb: T0 + 3600_000 })
  const r = checkAlive(opts, e.deps)
  assert.equal(r.outcome, 'stuck')
  assert.equal(alertOf(e).alerts['daemon-dead'].reason, 'heartbeat-invalid')
})

test('巡檢：inflight 的 pid 已經不在 → 不能拿來免告警', () => {
  const inflight = { key: 'desktop@0.2.99', step: 'publish', startedAt: new Date(T0 - 30 * 60_000).toISOString(), pid: 9999, platform: 'desktop', tag: 'v0.2.99', runId: '1' }
  const e = aliveEnv({ alive: [7000], hb: T0 - 30 * 60_000, files: { [STATE]: JSON.stringify(seededState({ inflight })) } })
  assert.equal(checkAlive(opts, e.deps).outcome, 'stuck')
})

// ---- 接線：主迴圈真的有裝停止處理、寫心跳

test('runDaemon：常駐模式會裝結束訊號處理、每輪寫心跳；收到訊號寫 daemon-stopped', async () => {
  const e = env()
  const proc = new EventEmitter()
  const exits = []
  proc.exit = (c) => exits.push(c)
  const r = await runDaemon({ ...opts, interval: 120, once: false }, e.deps, { proc, rounds: 2, sleep: async () => { e.clock.t += 120_000 } })
  assert.equal(r.code, 0)
  for (const sig of STOP_SIGNALS) assert.equal(proc.listenerCount(sig), 1, `沒裝 ${sig} 處理`)
  assert.equal(e.fsMap.get(HB), String(T0 + 120_000), '第二輪開頭的心跳')
  proc.emit('SIGTERM')
  assert.deepEqual(exits, [0])
  assert.equal(alertOf(e).alerts['daemon-stopped'].reason, 'SIGTERM')
})

test('runDaemon：--once 不裝處理、不寫心跳；拿不到單例鎖回 3', async () => {
  const e = env()
  const proc = new EventEmitter()
  await runDaemon({ ...opts, interval: 120, once: true }, e.deps, { proc, rounds: 1 })
  assert.equal(proc.listenerCount('SIGINT'), 0)
  assert.equal(e.fsMap.has(HB), false)
  const e2 = env({ files: { [PID_FILE]: lk(7000) }, alive: [7000] })
  e2.deps.isAutoPublish = () => true
  assert.equal((await runDaemon({ ...opts, interval: 120, once: false }, e2.deps, { proc: new EventEmitter(), rounds: 1 })).code, 3)
})

// ---- 啟動方式：WMI，不是 Node 的 detached

test('startDaemon：Windows 用 WMI Win32_Process.Create 啟動，命令列、工作目錄用環境變數傳；回新 pid', () => {
  const calls = []
  const run = (bin, args, o) => { calls.push({ bin, args, o }); return { status: 0, stdout: '31337\r\n', stderr: '' } }
  const d = realDeps({ state: path.resolve('/w/state.json') }, path.resolve('/repo'), { start: { run, platform: 'win32', spawnChild: () => { throw new Error('不該用 Node spawn') } } })
  const pid = d.startDaemon({ state: path.resolve('/w/state.json'), interval: 120, room: 'r1', dryRunOnly: true })
  assert.equal(pid, 31337)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].bin, 'powershell.exe')
  assert.ok(calls[0].args.join(' ').includes('Win32_Process'))
  assert.ok(calls[0].args.join(' ').includes('Create'))
  const cmdline = calls[0].o.env[WMI_ENV_CMDLINE]
  assert.ok(cmdline.includes('auto_publish.mjs'))
  for (const frag of ['--state', '--interval', '"120"', '--room', '"r1"', '--dry-run-only']) assert.ok(cmdline.includes(frag), frag)
  assert.ok(!cmdline.includes('--check-alive'), '常駐程式本體不能帶 --check-alive')
  assert.equal(calls[0].o.env[WMI_ENV_CWD], path.resolve('/repo'))
  assert.equal(calls[0].o.windowsHide, true)
})

test('WMI_START_SCRIPT：Create 帶 ShowWindow=0 的 ProcessStartupInformation，常駐程式不開可見視窗；不外包 conhost（pid 要是 node 的）', () => {
  assert.match(WMI_START_SCRIPT, /New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @\{ ShowWindow = \[uint16\]0 \}/)
  assert.match(WMI_START_SCRIPT, /Create -Arguments @\{[^}]*ProcessStartupInformation = \$si/)
  assert.ok(!/conhost/i.test(WMI_START_SCRIPT), '外包 conhost 會讓回傳 pid 不是 node 的')
})

test('startViaWmi：WMI 回非 0 或沒有 pid → 丟例外；buildCommandLine 每個參數加引號', () => {
  assert.throws(() => startViaWmi({ execPath: 'node', args: [], cwd: '/x' }, { run: () => ({ status: 1, stdout: '', stderr: '拒絕' }), platform: 'win32' }), /WMI 啟動失敗/)
  assert.throws(() => startViaWmi({ execPath: 'node', args: [], cwd: '/x' }, { run: () => ({ status: 0, stdout: '', stderr: '' }), platform: 'win32' }), /WMI 啟動失敗/)
  assert.equal(buildCommandLine('C:\\Program Files\\nodejs\\node.exe', ['a b.mjs', '--x']), '"C:\\Program Files\\nodejs\\node.exe" "a b.mjs" "--x"')
})

test('startViaWmi：非 Windows 退回 Node detached（只在 CI、開發機用）', () => {
  const seen = []
  const child = { pid: 5, on() {}, unref() { seen.push('unref') } }
  const pid = startViaWmi({ execPath: 'node', args: ['x'], cwd: '/c' }, { platform: 'linux', spawnChild: (bin, args, o) => { seen.push(o.detached); return child } })
  assert.equal(pid, 5)
  assert.deepEqual(seen, [true, 'unref'])
})

// ---- 參數與設定

test('parseArgs：--check-alive 可搭配 --room、--state、--interval；不能和其他子命令混用；告警類別可被 --ack-alert 清', () => {
  const ok = parseArgs(['--check-alive', '--room', 'r1', '--state', '/w/s.json', '--interval', '60'])
  assert.equal(ok.error, null)
  assert.equal(ok.checkAlive, true)
  for (const bad of [['--check-alive', '--once'], ['--check-alive', '--post-pending'], ['--check-alive', '--ack', 'desktop@0.2.1'], ['--check-alive', '--seed', '0.2.1']]) {
    assert.ok(parseArgs(bad).error, bad.join(' '))
  }
  assert.ok(ALERT_CAUSES.includes('daemon-stopped'))
  assert.ok(ALERT_CAUSES.includes('daemon-dead'))
  assert.equal(parseArgs(['--ack-alert', 'daemon-dead']).error, null)
})

// ---- 二審補強

test('runMain --check-alive：進入點真的走巡檢（沒在跑就啟動常駐程式、回 0），不會掉下去變成常駐程式', async () => {
  const e = aliveEnv({ pid: null })
  const r = await runMain(['--check-alive', '--state', STATE, '--room', 'r1'], { deps: e.deps, proc: new EventEmitter() })
  assert.equal(r.code, 0)
  assert.equal(e.starts.length, 1, '巡檢要呼叫 startDaemon')
  assert.equal(e.calls.git.length, 0, '巡檢不該去跑常駐程式的工作樹檢查')
  assert.ok(e.fsMap.has(ALERT))
})

test('isAutoPublishCmdline：只認常駐程式本體；子命令、編輯器、WMI 加了引號的參數都要判對', () => {
  const yes = [
    'node release/auto_publish.mjs --room r1',
    '"C:\\Program Files\\nodejs\\node.exe" "C:\\w\\release\\auto_publish.mjs" "--state" "C:\\s\\state.json" "--interval" "120" "--room" "r1"',
  ]
  const no = [
    'node release/auto_publish.mjs --check-alive --room r1',
    '"C:\\Program Files\\nodejs\\node.exe" "C:\\w\\release\\auto_publish.mjs" "--check-alive"',
    'node release/auto_publish.mjs --post-pending',
    'node release/auto_publish.mjs --ack desktop@0.2.1',
    'node release/auto_publish.mjs --ack-alert post-failed',
    'node release/auto_publish.mjs --seed 0.2.1 --yes',
    'node release/auto_publish.mjs --seed-desktop 0.2.1',
    'code C:\\w\\release\\auto_publish.mjs',
  ]
  for (const c of yes) assert.equal(isAutoPublishCmdline(c), true, c)
  for (const c of no) assert.equal(isAutoPublishCmdline(c), false, c)
})

test('啟動檢查沒過（主 checkout）：原因寫進 log 與 daemon-startup-failed 告警，回 2（沒有主控台可看）', async () => {
  const e = env()
  const r = await runMain(['--state', STATE], { deps: e.deps, proc: new EventEmitter() })
  assert.equal(r.code, 2)
  assert.ok(e.calls.logs.some((l) => l.includes('啟動失敗') && l.includes('主 checkout')))
  assert.equal(alertOf(e).alerts['daemon-startup-failed'].status, 'active')
})

test('啟動時沒攔到的例外：寫進 log 與告警，回 1', async () => {
  const e = env()
  e.deps.git = () => { throw new Error('git 壞了') }
  const r = await runMain(['--state', STATE], { deps: e.deps, proc: new EventEmitter() })
  assert.equal(r.code, 1)
  assert.ok(e.calls.logs.some((l) => l.includes('未預期的例外') && l.includes('git 壞了')))
  assert.equal(alertOf(e).alerts['daemon-startup-failed'].status, 'active')
})

test('常駐程式站穩後（取到單例鎖）把 daemon-startup-failed 標成已恢復', async () => {
  const e = env()
  await runMain(['--state', STATE], { deps: e.deps, proc: new EventEmitter() }) // 主 checkout → 失敗
  e.deps.git = (args) => ({ status: 0, stdout: args.includes('--absolute-git-dir') ? '/g/wt' : '/g', stderr: '' })
  await runDaemon({ ...opts, interval: 120, once: false }, e.deps, { proc: new EventEmitter(), rounds: 1, sleep: async () => {} })
  assert.equal(alertOf(e).alerts['daemon-startup-failed'].status, 'resolved')
})

test('巡檢：啟動後幾秒內新程序就不在了 → 立刻 daemon-start-failed 並貼群組', () => {
  const e = aliveEnv({ alive: [], started: 7001 })
  e.deps.waitMs = () => {}
  const r = checkAlive(opts, e.deps)
  assert.equal(r.outcome, 'start-failed')
  assert.equal(r.code, 1)
  assert.equal(alertOf(e).alerts['daemon-start-failed'].status, 'active')
  assert.equal(e.calls.posts.length, 0)
})

test('巡檢：啟動後新程序還活著 → restarted，並留下「剛重啟」標記', () => {
  const e = aliveEnv({ alive: [7001], started: 7001 })
  e.deps.waitMs = () => {}
  assert.equal(checkAlive(opts, e.deps).outcome, 'restarted')
  assert.equal(e.fsMap.has(path.join(path.dirname(STATE), 'auto-publish.restart')), true)
})

test('巡檢：上一次重啟過、這次仍然沒在跑 → 升成 daemon-start-failed 並貼群組（只貼一次）；看到它活著後標記清掉、告警恢復', () => {
  const e = aliveEnv({ alive: [], started: 7001 }) // 沒有 waitMs：不做當場檢查，只靠兩次巡檢判斷
  checkAlive(opts, e.deps)
  assert.equal(alertOf(e).alerts['daemon-start-failed'], undefined, '第一次只是重啟')
  checkAlive(opts, e.deps)
  assert.equal(alertOf(e).alerts['daemon-start-failed'].status, 'active')
  assert.equal(e.calls.posts.length, 0)
  checkAlive(opts, e.deps)
  assert.equal(e.calls.logs.filter((l) => l.startsWith('巡檢告警（daemon-start-failed')).length, 1, '第三次不重複記')
  e.deps.pidAlive = (p) => p === 7000
  e.fsMap.set(PID_FILE, lk(7000))
  e.fsMap.set(HB, String(T0))
  assert.equal(checkAlive(opts, e.deps).outcome, 'alive')
  assert.equal(e.fsMap.has(path.join(path.dirname(STATE), 'auto-publish.restart')), false)
  assert.equal(alertOf(e).alerts['daemon-start-failed'].status, 'resolved')
})

test('手冊第 9 節：新排程用 -Force 直接覆蓋、不先 Unregister；不用工作排程器不收的 MaxValue', () => {
  const doc = fs.readFileSync(new URL('../../../docs/release/自動發佈運行手冊.md', import.meta.url), 'utf8')
  const sec = doc.slice(doc.indexOf('## 9.'))
  assert.ok(!sec.includes('MaxValue'), '-RepetitionDuration MaxValue 工作排程器不收')
  assert.ok(!sec.includes('Unregister-ScheduledTask'), '換排程與回退都用 Register-ScheduledTask -Force 覆蓋')
  assert.ok(/Register-ScheduledTask[^\n]*-Force/.test(sec))
})

test('ALERT_CAUSES 含 daemon-start-failed', () => {
  assert.ok(ALERT_CAUSES.includes('daemon-start-failed'))
})

test('#2448 runMain 巡檢丟例外：記「巡檢失敗」並寫 patrol-failed 告警，不誤記啟動失敗；下一次巡檢跑完標恢復', async () => {
  const e = aliveEnv({ pid: null }); e.deps.exists = () => { throw new Error('exists 壞了') }
  const r = await runMain(['--check-alive', '--state', STATE], { deps: e.deps, proc: new EventEmitter() })
  assert.equal(r.code, 1); assert.ok(e.calls.logs.some((l) => l.includes('巡檢失敗')))
  assert.equal(alertOf(e).alerts['patrol-failed'].status, 'active', '巡檢自己壞掉要寫自己的告警，電腦版才代寄得出去'); assert.ok(!alertOf(e).alerts['daemon-startup-failed']); assert.ok(ALERT_CAUSES.includes('patrol-failed'))
  e.deps.exists = (p) => e.fsMap.has(p); e.fsMap.set(PID_FILE, lk(7000)); e.fsMap.set(HB, String(T0 - 60_000)); e.deps.pidAlive = (p) => p === 7000
  assert.equal((await runMain(['--check-alive', '--state', STATE], { deps: e.deps, proc: new EventEmitter() })).code, 0); assert.equal(alertOf(e).alerts['patrol-failed'].status, 'resolved', '下一次巡檢跑完就標恢復')
})
test('#2448 runMain 代貼丟例外：記「代貼失敗」並寫 post-failed 告警，不誤記啟動失敗', async () => {
  const e = env(); e.deps.postConfigPath = '/cfg/post.json'; e.deps.exists = () => { throw new Error('exists 壞了') }
  const r = await runMain(['--post-pending', '--state', STATE], { deps: e.deps, proc: new EventEmitter() })
  assert.equal(r.code, 1); assert.ok(e.calls.logs.some((l) => l.includes('代貼失敗')))
  assert.equal(alertOf(e).alerts['post-failed'].status, 'active', '代貼自己壞掉也要有人看得到'); assert.ok(!alertOf(e).alerts['daemon-startup-failed'])
})

test('#2448 runMain --ack 丟例外：記「一次性指令失敗」，不誤記常駐程式啟動失敗', async () => {
  const e = env()
  e.deps.createLock = () => { throw new Error('createLock 壞了') }
  const r = await runMain(['--ack', 'desktop@0.2.99', '--state', STATE], { deps: e.deps, proc: new EventEmitter() })
  assert.equal(r.code, 1)
  assert.ok(e.calls.logs.some((l) => l.includes('一次性指令失敗')), 'log 要分得出是一次性指令失敗')
  assert.ok(!e.fsMap.has(ALERT) || !alertOf(e).alerts['daemon-startup-failed'], '不能寫 daemon-startup-failed 告警')
})

test('#2448 runMain 常駐模式丟例外：照舊記啟動失敗並寫告警', async () => {
  const e = env()
  e.deps.git = () => { throw new Error('git 壞了') }
  const r = await runMain(['--state', STATE], { deps: e.deps, proc: new EventEmitter() })
  assert.equal(r.code, 1)
  assert.ok(e.calls.logs.some((l) => l.includes('啟動失敗')), '常駐模式照舊記啟動失敗')
  assert.equal(alertOf(e).alerts['daemon-startup-failed'].status, 'active')
})
