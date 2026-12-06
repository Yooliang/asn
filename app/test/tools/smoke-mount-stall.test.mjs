// #2744 冒煙「Vue 還沒掛上」偶發失敗：失敗時要留下現場，而且測試行程自己停頓的時間不能算在頁面頭上。
// 起因：發版流程在 Windows 上 616 個情境同一個瀏覽器、同一個 node 行程循序跑，靜態伺服器與偵錯驅動共用事件迴圈；
// 一次卡頓讓 list-dev-more-modern 等滿 15 秒，訊息只有一句 v-cloak，現場一個字都沒留下。
// 這支全部不開瀏覽器、不真的等 15 秒：時間用假時鐘，偵錯協定用假的 send／事件。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { waitMounted } from '../smoke/lib/cdp-lib.mjs'
import { loadScenarioPage } from '../smoke/lib/scenario-page.mjs'
import { describeMountStall, mountStallSnapshotSource } from '../smoke/lib/mount-stall.mjs'
import { makeLoopLagMeter, trackPendingRequests, watchStall } from '../smoke/lib/stall-watch.mjs'
import { makeFakeClock } from '../helpers/fake-clock.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

// 真資料：實驗時壓住一個模組請求、等到逾時當場抓到的原始輸出（埠號是佔位字）
const REAL = JSON.parse(fs.readFileSync(new URL('../fixtures/smoke-mount-stall-2744.json', import.meta.url), 'utf8'))
const SNAP = { readyState: REAL.diag.readyState, cloak: REAL.diag.cloak, calls: REAL.diag.calls, res: REAL.diag.res }
const PENDING = REAL.pending.map(u => u.replace('PORT', '54321'))
const read = f => fs.readFileSync(new URL(`../smoke/${f}`, import.meta.url), 'utf8')
const noEnglish = text => assert.doesNotMatch(text.replace(/[\w./-]+\.mjs/g, ''), /[A-Za-z]{2,}/, `白話訊息不夾英文：${text}`)

// ---- 等掛上：期限 ＝ 額度 ＋ 測試行程自己停頓掉的時間 ----
test('#2744 冒煙：測試程式自己停住的時間不算進等待額度，頁面稍後掛上就成功', async () => {
  const c = makeFakeClock()
  let stalled = 0, naps = 0
  const check = async () => (c.now() >= 1500 ? { ok: true, why: '' } : { ok: false, why: '還沒掛上' })
  // 第二次睡的時候，測試行程停了 800 毫秒：假時間往前走，頁面也沒機會載（要到 1500 才掛得上）
  const nap = async ms => { c.jump(ms); if (++naps === 2) { c.jump(800); stalled += 800 } }
  const r = await waitMounted(check, 1000, { now: c.now, nap, stalledMs: () => stalled })
  assert.equal(r.ok, true, '停頓的 800 毫秒不該算進頁面的額度')
  assert.equal(r.stalledMs, 800)
})

test('#2744 冒煙：沒有停頓時期限與原本逐位元相同（不是拉長等待）', async () => {
  const c = makeFakeClock()
  let calls = 0
  const r = await waitMounted(async () => { calls++; return { ok: false, why: '沒掛上' } }, 1000, { now: c.now, nap: c.nap })
  assert.equal(calls, 6, '0、200、…、1000 毫秒各量一次，跟原本每 200 毫秒量一次到期限為止一樣')
  assert.deepEqual({ ok: r.ok, why: r.why, waitedMs: r.waitedMs, stalledMs: r.stalledMs }, { ok: false, why: '沒掛上', waitedMs: 1000, stalledMs: 0 })
})

test('#2744 冒煙：開始等之前就發生的停頓不計入額度', async () => {
  const c = makeFakeClock()
  let calls = 0
  const r = await waitMounted(async () => { calls++; return { ok: false, why: '沒掛上' } }, 1000, { now: c.now, nap: c.nap, stalledMs: () => 5000 })
  assert.equal(calls, 6)
  assert.equal(r.waitedMs, 1000)
  assert.equal(r.stalledMs, 0, '5000 是等之前就累積的，這一次等的期間沒有新增')
})

// 舊版 waitMounted 的原文（#2744 之前）：期限在開始等的那一刻就定死、每 200 毫秒量一次；這裡只把 Date.now／sleep 換成假時鐘的 now／nap
const oldWaitMounted = async (check, timeoutMs, { now, nap }) => {
  const deadline = now() + timeoutMs
  let c = await check()
  while (!c.ok && now() < deadline) { await nap(200); c = await check() }
  return c
}
// 固定種子的偽亂數（mulberry32）：每次跑出同一批組合，紅燈時可重現
const seeded = seed => () => {
  seed = (seed + 0x6D2B79F5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
// 跑一組：額度 timeoutMs、頁面在假時間 mountAt 毫秒掛上、每次量測耗時依序取 costs（循環）；回量測次數、結束的假時間、最後一次量到的結果
const runCase = async (waiter, { timeoutMs, mountAt, costs }) => {
  const c = makeFakeClock()
  let calls = 0
  const check = async () => { calls++; c.jump(costs[calls % costs.length]); return c.now() >= mountAt ? { ok: true, why: '' } : { ok: false, why: `第 ${calls} 次沒掛上` } }
  const r = await waiter(check, timeoutMs, { now: c.now, nap: c.nap })
  return { calls, endedAt: c.now(), ok: r.ok, why: r.why }
}

test('#2744 冒煙：沒有停頓時，新算法與舊版 waitMounted 逐位元相同（量測次數、結束時間、結果）：邊界值與 400 組固定種子亂數', async () => {
  const cases = []
  for (const timeoutMs of [0, 200, 1000, 3000]) for (const mountAt of [0, 199, 200, 201, 999, 1000, 1001, 3000]) cases.push({ timeoutMs, mountAt, costs: [0] })   // 量測不耗時：結束時間剛好落在期限上
  const rnd = seeded(2744)
  for (let i = 0; i < 400; i++) cases.push({ timeoutMs: Math.floor(rnd() * 3001), mountAt: Math.floor(rnd() * 4000), costs: Array.from({ length: 5 }, () => Math.floor(rnd() * 400)) })
  for (const [i, args] of cases.entries()) assert.deepEqual(await runCase(waitMounted, args), await runCase(oldWaitMounted, args), `第 ${i} 組與舊算法不同：${JSON.stringify(args)}`)
})

test('#2744 冒煙：判逾時前先讓停頓計時器入帳（停頓剛好發生在量測的等待裡，額度還沒入帳就判逾時是誤判）', async () => {
  const c = makeFakeClock()
  let stalled = 0, unbooked = 0, calls = 0
  // 第 3 次量測的等待裡測試行程停了 800 毫秒：量測停頓的計時器還沒機會跑（unbooked）；下一次睡覺時計時器才跑、停頓才入帳
  const check = async () => { calls++; if (calls === 3) { c.jump(800); unbooked = 800 } return c.now() >= 1500 ? { ok: true, why: '' } : { ok: false, why: '還沒掛上' } }
  const nap = async ms => { c.jump(ms); stalled += unbooked; unbooked = 0 }
  const r = await waitMounted(check, 1000, { now: c.now, nap, stalledMs: () => stalled })
  assert.equal(r.ok, true, '第 3 次量測回來時假時間已過 1000，但那 800 毫秒的停頓還沒入帳：要先讓計時器跑一次再判')
  assert.equal(r.stalledMs, 800)
  assert.deepEqual({ calls, waitedMs: r.waitedMs }, { calls: 5, waitedMs: 1600 })
})

// ---- 事件迴圈停頓量測 ----
const fakeTimers = () => {
  const s = { tick: null, cleared: [] }
  s.setTimer = cb => { s.tick = cb; return { id: 1 } }
  s.clearTimer = t => { s.cleared.push(t) }
  return s
}

test('#2744 冒煙：事件迴圈停頓量測（假時鐘）：單次不超過門檻不計、超過才計、總和有上限、停了就不再累計', () => {
  const c = makeFakeClock(), t = fakeTimers()
  const m = makeLoopLagMeter({ now: c.now, setTimer: t.setTimer, clearTimer: t.clearTimer, intervalMs: 50, minStallMs: 500, maxCreditMs: 2000 })
  for (const gap of [50, 50, 120, 600, 50]) { c.jump(gap); t.tick() }   // 多出來的：0、0、70、550、0；只有 550 超過 500
  assert.equal(m.stalledMs(), 550)
  c.jump(14850); t.tick()                                              // 多出來 14800：總和被上限封在 2000
  assert.equal(m.stalledMs(), 2000)
  m.stop()
  assert.equal(t.cleared.length, 1)
  c.jump(5000); t.tick()
  assert.equal(m.stalledMs(), 2000, '停了之後不再累計')
})

test('#2744 冒煙：事件迴圈停頓量測（真計時器）：凍住測試行程 700 毫秒就量得到', async () => {
  const m = makeLoopLagMeter({ minStallMs: 300 })
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700)   // 整個行程停住，跟發版機器卡頓時一樣
    await waitFor(() => m.stalledMs() >= 500, { what: '量到事件迴圈停頓' })
  } finally { m.stop() }
  assert.ok(m.stalledMs() >= 500)
})

// ---- 還沒回來的請求 ----
const fakeCdp = () => {
  const handlers = new Set()
  return { handlers, on: h => { handlers.add(h); return () => handlers.delete(h) }, emit: d => { for (const h of [...handlers]) h(d) } }
}
const net = (sessionId, method, params) => ({ sessionId, method, params })

test('#2744 冒煙：還沒回來的請求清單（只收這一頁、完成與失敗的都移出、失敗另記）', () => {
  const cdp = fakeCdp()
  const t = trackPendingRequests(cdp, 'S1')
  const sent = (id, url) => cdp.emit(net('S1', 'Network.requestWillBeSent', { requestId: id, request: { url } }))
  sent('1', 'http://127.0.0.1:54321/lib/a.mjs'); sent('2', 'http://127.0.0.1:54321/lib/b.mjs'); sent('3', 'http://127.0.0.1:54321/lib/core/ui-kit.mjs')
  cdp.emit(net('S1', 'Network.loadingFinished', { requestId: '1' }))
  cdp.emit(net('S1', 'Network.loadingFailed', { requestId: '2', errorText: 'net::ERR_CONNECTION_RESET' }))
  cdp.emit(net('S2', 'Network.requestWillBeSent', { requestId: '9', request: { url: 'http://127.0.0.1:54321/別的分頁.mjs' } }))
  assert.deepEqual(t.pending(), ['http://127.0.0.1:54321/lib/core/ui-kit.mjs'])
  assert.deepEqual(t.failed(), ['http://127.0.0.1:54321/lib/b.mjs net::ERR_CONNECTION_RESET'])
  t.stop()
  sent('4', 'http://127.0.0.1:54321/lib/c.mjs')
  assert.equal(t.pending().length, 1, '停了之後不再收')
})

test('#2744 冒煙：watchStall 先開網路事件再回傳，stop 把事件訂閱與計時器都收掉', async () => {
  const cdp = fakeCdp(), t = fakeTimers(), sent = []
  const S = async method => { sent.push(method); return {} }
  const w = await watchStall(cdp, 'S1', S, { meter: { setTimer: t.setTimer, clearTimer: t.clearTimer } })
  assert.deepEqual(sent, ['Network.enable'])
  assert.equal(cdp.handlers.size, 1)
  assert.equal(typeof w.stalledMs(), 'number')
  assert.deepEqual(w.pending(), [])
  w.stop()
  assert.equal(cdp.handlers.size, 0)
  assert.equal(t.cleared.length, 1)
})

// ---- 卡住現場的白話說明 ----
test('#2744 冒煙：卡住現場的白話說明（用實驗抓到的真現場）', () => {
  const r = describeMountStall({ why: REAL.why, snap: SNAP, pending: PENDING, stalledMs: 0, waitedMs: REAL.ms })
  assert.equal(r.text, '頁面開頭有 1 個檔案一直沒載完（lib/core/ui-kit.mjs），頁面程式還沒開始執行')
  noEnglish(r.text)
  assert.equal(r.detail, `readyState=interactive cloak=true __smokeCalls=0 resources=250 pending=[${PENDING[0]}] failed=[] loopStalledMs=0 waitedMs=15282`)
})

test('#2744 冒煙：卡住現場的白話說明（其餘各種情況，每句都不夾英文）', () => {
  const base = { why: REAL.why, snap: SNAP, pending: [], stalledMs: 0, waitedMs: 15300 }
  const cases = [
    [{ snap: { ...SNAP, calls: 4 } }, '頁面程式已經開始執行（已向後台要了 4 次資料），但畫面一直沒有掛上，請看上面的主控台訊息'],
    [{ snap: { ...SNAP, calls: 4 }, pending: PENDING }, `頁面程式已經開始執行（已向後台要了 4 次資料），但畫面一直沒有掛上，請看上面的主控台訊息；另外還有 1 個檔案沒載完（lib/core/ui-kit.mjs）`],
    [{}, '頁面載入後 15 秒內沒有掛上，也找不到沒載完的檔案（頁面狀態：解析完成）'],
    [{ snap: { ...SNAP, readyState: 'loading' } }, '頁面載入後 15 秒內沒有掛上，也找不到沒載完的檔案（頁面狀態：載入中）'],
    [{ snap: null }, '頁面已經沒有回應，抓不到現場（可能是分頁被關掉或瀏覽器當掉）'],
    [{ pending: ['http://127.0.0.1:54321/lib/a.mjs', 'http://127.0.0.1:54321/lib/b.mjs', 'http://127.0.0.1:54321/lib/c.mjs'] }, '頁面開頭有 3 個檔案一直沒載完（lib/a.mjs 等），頁面程式還沒開始執行'],
    [{ stalledMs: 2000, waitedMs: 17000 }, '測試程式自己中途停了約 2.0 秒（這段時間不計入等待）；頁面載入後 15 秒內沒有掛上，也找不到沒載完的檔案（頁面狀態：解析完成）'],
  ]
  for (const [over, expected] of cases) {
    const r = describeMountStall({ ...base, ...over })
    assert.equal(r.text, expected)
    noEnglish(r.text)
  }
})

test('#2744 冒煙：不是「沒掛上」的失敗（例如找不到特徵元素）保留原本的訊息，不亂套卡住的說法', () => {
  const r = describeMountStall({ why: '找不到特徵元素 #app.win .rail', snap: { ...SNAP, cloak: false }, pending: PENDING, stalledMs: 0, waitedMs: 3000 })
  assert.equal(r.text, '找不到特徵元素 #app.win .rail')
  assert.match(r.detail, /cloak=false/)
})

test('#2744 冒煙：抓現場的表達式量得到頁面狀態、v-cloak、向後台要資料的次數、資源數', () => {
  const doc = { readyState: 'interactive', querySelector: sel => (sel === '#app' ? { hasAttribute: n => n === 'v-cloak' } : null) }
  const sandbox = { document: doc, performance: { getEntriesByType: () => new Array(250) }, __smokeCalls: [['startup_info', {}], ['store_load', {}]] }
  const got = JSON.parse(JSON.stringify(vm.runInNewContext(mountStallSnapshotSource(), sandbox)))
  assert.deepEqual(got, { readyState: 'interactive', cloak: true, calls: 2, res: 250 })
  const none = JSON.parse(JSON.stringify(vm.runInNewContext(mountStallSnapshotSource(), { document: { readyState: 'loading', querySelector: () => null }, performance: { getEntriesByType: () => [] } })))
  assert.deepEqual(none, { readyState: 'loading', cloak: null, calls: 0, res: 0 })
})

// ---- 整段：假的 S 呼叫 loadScenarioPage ----
const SC = { name: 'x', page: 'pages/list/list.html', ready: '#app.win .rail' }
const fakeS = (mountResult, snap) => {
  const evals = []
  const S = async (method, p) => {
    if (!method.endsWith('.evaluate')) return {}
    evals.push(p.expression)
    return { result: { value: p.expression.includes('__smokeCalls') ? snap : mountResult() } }
  }
  return { S, evals }
}
const watchOf = (over = {}) => ({ stalledMs: () => 0, pending: () => PENDING, failed: () => [], ...over })

test('#2744 冒煙：載入失敗時 loadScenarioPage 自己組出卡住現場', async () => {
  const c = makeFakeClock()
  const { S } = fakeS(() => ({ ok: false, why: REAL.why }), SNAP)
  const r = await loadScenarioPage(S, SC, { base: 'http://127.0.0.1:54321', source: '', timeoutMs: 400, watch: watchOf(), now: c.now, nap: c.nap })
  assert.equal(r.check.ok, false)
  assert.equal(r.check.waitedMs, 400)
  assert.match(r.scene.text, /1 個檔案一直沒載完（lib\/core\/ui-kit\.mjs）/)
  assert.match(r.scene.detail, /__smokeCalls=0 resources=250 pending=\[http:\/\/127\.0\.0\.1:54321\/lib\/core\/ui-kit\.mjs\]/)
})

test('#2744 冒煙：loadScenarioPage 把測試行程的停頓交給 waitMounted，頁面稍後掛上就成功、沒有現場', async () => {
  const c = makeFakeClock()
  let stalled = 0, naps = 0
  const { S, evals } = fakeS(() => (c.now() >= 1500 ? { ok: true, why: '' } : { ok: false, why: REAL.why }), SNAP)
  const nap = async ms => { c.jump(ms); if (++naps === 2) { c.jump(800); stalled += 800 } }
  const r = await loadScenarioPage(S, SC, { base: 'http://127.0.0.1:54321', source: '', timeoutMs: 1000, watch: watchOf({ stalledMs: () => stalled }), now: c.now, nap })
  assert.equal(r.check.ok, true)
  assert.equal(r.scene, null)
  assert.ok(evals.every(e => !e.includes('__smokeCalls')), '掛上了就不用抓現場')
})

test('#2744 冒煙：不帶 watch（其他腳本）時失敗路徑多做的事為零：不抓現場、scene 是 null', async () => {
  const c = makeFakeClock()
  const { S, evals } = fakeS(() => ({ ok: false, why: REAL.why }), SNAP)
  const r = await loadScenarioPage(S, SC, { base: 'http://127.0.0.1:54321', source: '', timeoutMs: 400, now: c.now, nap: c.nap })
  assert.equal(r.check.ok, false)
  assert.equal(r.scene, null)
  assert.ok(evals.every(e => !e.includes('__smokeCalls')))
})

// ---- 接線（smoke-ui 是會自己啟動的腳本，最後這一哩只能比對原始碼） ----
test('#2744 冒煙：smoke-ui 建監看、傳給 loadScenarioPage、失敗訊息取白話現場並印出；其他三支腳本不受影響', () => {
  const ui = read('smoke-ui.mjs')
  assert.match(ui, /await watchStall\(cdp, sessionId, S\)/)
  assert.match(ui, /loadScenarioPage\(S, sc, \{[^}]*\bwatch\b[^}]*\}\)/)
  assert.match(ui, /let loaded\r?\n\s*try \{ loaded = await loadScenarioPage\([^\r\n]*\} finally \{ watch\.stop\(\) \}/, '載入頁面中途丟錯也要解掉監看（計時器與網路事件訂閱）')
  assert.match(ui, /const \{ evalCheck, check: mounted, scene \} = loaded/)
  assert.match(ui, /沒有掛上：\$\{scene\?\.text \?\? check\.why\}/)
  assert.match(ui, /卡住現場：\$\{scene\.detail\}/)
  for (const f of ['shots/ui-shots.mjs', 'shots/hit-targets.mjs', 'shots/settings-effects.mjs']) assert.doesNotMatch(read(f), /watchStall|stalledMs/, `${f} 不該動到`)
})
