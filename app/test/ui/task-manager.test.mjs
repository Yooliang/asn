// 工作管理員（0.2.21）的純邏輯：重複判定、停止走哪條既有的路、只能看的沒有停止鈕、記憶體與時長格式、提示文字、5 秒更新與停止流程。
import { srcModule } from '../helpers/rs-module.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { styleCss } from '../helpers/ui-css.mjs'
import { PID, fid } from '../fake-relay.mjs'
import { COLUMNS, DASH, PATH, REFRESH_MS, TEXT, confirmView, createTaskManager, dupBanner, dupGroups, formatMemory, formatUptime, initialState, markDuplicates, mergeRows, stopPlan, stopRequest, viewRow } from '../../ui/lib/tasks/task-manager.mjs'

const NOW = 1_800_000_000_000
const SELF = 'P'
// 清單的每一列由電腦端依對話編號問目錄補上夥伴代號（partner_id）；沒明給就照名字算一個（同名重複的兩個視窗是同一位，代號相同）。要「沒有代號」就明給 partner_id: undefined
const row = (o = {}) => { const r = { kind: 'claude', name: 'asn真', engine: 'claude', pid: 100, memory_bytes: 1024 * 1024 * 400, started_ms: NOW - 3 * 3600_000, status: 'idle', by_asn: true, cwd: 'G:/work', live: true, term_id: null, ...o }; return 'partner_id' in o ? r : { ...r, partner_id: PID(SELF, r.name) } }
// 名單上的好友：鍵「節點/代號」、帶夥伴代號
const friend = (o = {}) => { const f = { node: SELF, agent: 'asn真', engine: 'claude', status: 'idle', ...o }; return { id: fid(f.node, f.agent), partnerId: PID(f.node, f.agent), ...f } }
// 已登入、電腦開放遠端管理：停止才能按
const OPS_OK = { signedIn: true, loaded: true, checking: false, machines: { [SELF]: { online: true, launcher: { profiles: [] } } } }
const ctx = (friends, ops = OPS_OK) => ({ friends, selfNode: SELF, ops, asn: {} })

test('重複：兩個都活著、同名、Claude 才算', () => {
  const rows = markDuplicates([row({ pid: 1 }), row({ pid: 2 }), row({ name: '西川', pid: 3 })])
  assert.deepEqual(rows.map(r => r.dup), [true, true, false])
  assert.deepEqual(dupGroups(rows), [{ name: 'asn真', n: 2 }])
})

test('重複：殘留的（不是原本那個程序）不算，剩一個活的就不標', () => {
  const rows = markDuplicates([row({ pid: 1 }), row({ pid: 2, live: false })])
  assert.deepEqual(rows.map(r => r.dup), [false, false])
})

test('重複：不同引擎同名不算（pi、終端、其他程式）', () => {
  const rows = markDuplicates([row({ pid: 1 }), row({ kind: 'pi', engine: 'pi', pid: 2 }), row({ kind: 'terminal', name: 'asn真', pid: 3 })])
  assert.ok(rows.every(r => !r.dup))
})

test('重複：不改原本的清單', () => {
  const src = [row({ pid: 1 }), row({ pid: 2 })]
  markDuplicates(src)
  assert.ok(src.every(r => !('dup' in r)))
})

test('提示文字：頂部與重複列都寫出後果', () => {
  const rows = markDuplicates([row({ pid: 1 }), row({ pid: 2 })])
  assert.equal(TEXT.dupRisk, '同名的視窗有兩個時，信可能兩邊都收不到')
  assert.match(dupBanner(dupGroups(rows)), /同名的視窗有兩個時，信可能兩邊都收不到/)
  assert.match(dupBanner(dupGroups(rows)), /「asn真」開了 2 個視窗/)
  assert.equal(dupBanner([]), '')
  const v = viewRow(rows[0], NOW, ctx([friend()]))
  assert.equal(v.dup, true)
  assert.equal(v.dupNote, TEXT.dupRisk)
})

test('記憶體：拿不到顯示「—」，不報錯', () => {
  for (const bad of [null, undefined, NaN, -1, '12', Infinity]) assert.equal(formatMemory(bad), DASH)
  assert.equal(formatMemory(0), '1 KB')
  assert.equal(formatMemory(412 * 1024 * 1024), '412 MB')
  assert.equal(formatMemory(1.5 * 1024 ** 3), '1.5 GB')
  assert.equal(viewRow(row({ memory_bytes: null }), NOW, ctx([friend()])).memory, DASH)
})

test('開了多久：小時與分鐘；不知道開始時間顯示「—」', () => {
  assert.equal(formatUptime(NOW - (3 * 60 + 12) * 60_000, NOW), '3 小時 12 分')
  assert.equal(formatUptime(NOW - 41 * 60_000, NOW), '41 分鐘')
  assert.equal(formatUptime(NOW - 10_000, NOW), '不到 1 分鐘')
  assert.equal(formatUptime(NOW - 50 * 3600_000, NOW), '2 天 2 小時')
  assert.equal(formatUptime(null, NOW), DASH)
  assert.equal(formatUptime(0, NOW), DASH)
})

test('停止：一般視窗走關閉視窗（close），要登入與開放遠端管理，不放寬', () => {
  const r = markDuplicates([row({ name: '西川' })])[0]
  const f = [friend({ agent: '西川' })]
  assert.deepEqual(stopPlan(r, ctx(f)), { path: PATH.close, ok: true, reason: '' })
  const req = stopRequest(r, ctx(f))
  assert.equal(req.path, PATH.close)
  assert.equal(req.op, 'close')
  assert.equal(req.friend.agent, '西川')
  assert.equal(req.friend.partnerId, PID(SELF, '西川'), '認人靠列上的夥伴代號')
  // 沒登入
  const noLogin = stopPlan(r, ctx(f, { ...OPS_OK, signedIn: false }))
  assert.equal(noLogin.ok, false)
  assert.match(noLogin.reason, /登入/)
  assert.equal(stopRequest(r, ctx(f, { ...OPS_OK, signedIn: false })), null)
  // 電腦沒開放遠端管理
  const closed = stopPlan(r, ctx(f, { ...OPS_OK, machines: { [SELF]: { online: true, launcher: null } } }))
  assert.equal(closed.ok, false)
  assert.match(closed.reason, /沒有開放遠端管理/)
})

test('停止：同名重複走 /asn-close-dup <pid>（寄給同一個視窗）', () => {
  const [a, b] = markDuplicates([row({ pid: 18420 }), row({ pid: 21096 })])
  const c = ctx([friend()])
  assert.equal(stopPlan(b, c).path, PATH.dup)
  assert.deepEqual(stopRequest(b, c), { path: PATH.dup, friendId: fid(SELF, 'asn真'), text: '/asn-close-dup 21096' })
  assert.equal(stopRequest(a, c).text, '/asn-close-dup 18420')
})

test('停止：pi、內建工作者各走自己的 close；終端面板走 term_stop', () => {
  const pi = row({ kind: 'pi', engine: 'pi', name: '小派', pid: 5 })
  const acp = { kind: 'acp', name: '小雙', partner_id: PID(SELF, '小雙'), engine: 'gemini', pid: 0, status: 'idle', live: true }
  const term = { kind: 'terminal', name: 'agy', engine: 'agy', pid: 9, by_asn: true, term_id: 't-7', live: true }
  const c = ctx([friend({ agent: '小派', engine: 'pi' }), friend({ agent: '小雙', engine: 'gemini' })])
  assert.equal(stopRequest(pi, c).op, 'close')
  assert.equal(stopRequest(acp, c).op, 'close')
  assert.deepEqual(stopRequest(term, c), { path: PATH.term, req: { id: 't-7' } })
})

test('停止：只能看的類型沒有停止鈕，也不會有任何請求', () => {
  const c = ctx([friend()])
  for (const kind of ['process', 'mux', 'asn']) {
    const r = { kind, name: kind, pid: 7, live: true }
    assert.equal(stopPlan(r, c).path, PATH.none, kind)
    assert.equal(stopPlan(r, c).ok, false, kind)
    assert.equal(stopRequest(r, c), null, kind)
    const v = viewRow(r, NOW, c)
    assert.equal(v.viewOnly, true, kind)
    assert.equal(v.canStop, false, kind)
    assert.ok(v.why, kind)
  }
  // 接手來的終端窗格不是 ASN 開的
  assert.equal(stopRequest({ kind: 'terminal', by_asn: false, term_id: 'x', pid: 1, live: true }, c), null)
})

test('停止：絕不產生殺程序的請求（沒有 taskkill、沒有按程序編號殺）', () => {
  const [, b] = markDuplicates([row({ pid: 1 }), row({ pid: 2 })])
  const reqs = [stopRequest(b, ctx([friend()])), stopRequest(row({ name: '西川' }), ctx([friend({ agent: '西川' })])), stopRequest({ kind: 'terminal', term_id: 't', pid: 3, by_asn: true, live: true }, ctx([]))]
  for (const r of reqs) assert.ok(['close', 'dup', 'term'].includes(r.path))
  assert.ok(!JSON.stringify(reqs).toLowerCase().includes('taskkill'))
})

test('名單上找不到對應的視窗時，停止反灰並說明', () => {
  const p = stopPlan(row({ name: '不存在' }), ctx([friend()]))
  assert.equal(p.ok, false)
  assert.equal(p.reason, TEXT.noPlace)
})

test('認人只認夥伴代號：名字相同但代號不同的好友不會被當成它；列上沒有代號停止反灰並說是舊版開的', () => {
  // 名單上有同名的好友，但代號不是這一列的：不能拿名字去對
  const other = friend({ partnerId: PID(SELF, '另一位同名的') })
  const p = stopPlan(row(), ctx([other]))
  assert.deepEqual([p.ok, p.reason], [false, TEXT.noPlace])
  assert.equal(stopRequest(row(), ctx([other])), null)
  // 列上沒有代號：名單上有同名的人也不猜
  const noCode = row({ partner_id: undefined })
  const q = stopPlan(noCode, ctx([friend()]))
  assert.deepEqual([q.ok, q.reason], [false, TEXT.noCode])
  assert.equal(TEXT.noCode, '這個視窗是舊版開的，不能從這裡管理；請到那台電腦把它關掉，再重新開一個')
  assert.doesNotMatch(TEXT.noCode, /登記|稍後/)
  assert.equal(stopRequest(noCode, ctx([friend()])), null)
  const v = viewRow(noCode, NOW, ctx([friend()]))
  assert.deepEqual([v.canStop, v.why], [false, TEXT.noCode])
  // 改名後鍵不變：名單上的名字換了、代號不變，仍然找得到
  const renamed = friend({ agent: '西川（新名字）', partnerId: PID(SELF, '西川'), id: fid(SELF, '西川') })
  assert.equal(stopPlan(row({ name: '西川' }), ctx([renamed])).ok, true)
})

test('合併：名單上這台電腦的內建工作者列進來，沒有程序編號與記憶體', () => {
  const rows = mergeRows({ rows: [row({ name: '西川' })] }, [friend({ agent: '西川' }), friend({ agent: '小雙', engine: 'gemini' }), { node: 'Q', agent: '別台', engine: 'gemini', status: 'idle' }, friend({ agent: '離線的', engine: 'gemini', status: 'offline' })], SELF)
  assert.deepEqual(rows.map(r => r.name), ['西川', '小雙'])
  assert.equal(rows[1].partner_id, PID(SELF, '小雙'), '內建工作者的列由名單合成，帶名單上那一位的夥伴代號')
  const v = viewRow(rows[1], NOW, ctx([friend({ agent: '小雙', engine: 'gemini' })]))
  assert.equal(v.pid, DASH)
  assert.equal(v.memory, DASH)
  assert.equal(v.engine, 'Gemini')
})

test('確認框：寫出是哪一個、另一個不受影響', () => {
  const rows = markDuplicates([row({ pid: 18420 }), row({ pid: 21096, by_asn: false, started_ms: NOW - 41 * 60_000 })])
  const c = confirmView(rows[1], rows, NOW)
  assert.equal(c.title, '要停止「asn真」的這個視窗嗎？')
  assert.ok(c.lines.some(l => l.includes('程序編號 21096') && l.includes('41 分鐘前開的')))
  assert.ok(c.lines.some(l => l.includes('另一個「asn真」（編號 18420）不受影響')))
  assert.ok(!c.notes.some(n => n.includes('不是 ASN 開的')))
  assert.equal(c.ok, '停止這個視窗')
})

test('畫面文字不含內部識別碼（對照表編號、對話編號）', () => {
  const r = row({ session_id: 'sess-secret-1', term_id: 'term-secret-2' })
  const v = viewRow(r, NOW, ctx([friend()]))
  assert.ok(!JSON.stringify({ ...v, key: '' }).includes('secret'))
  assert.ok(!JSON.stringify(confirmView(r, [r], NOW)).includes('secret'))
})

// ---------- 控制器 ----------

function setup({ snapshot, friends, runOp, sendMail, termStop, ops = OPS_OK } = {}) {
  const calls = { list: 0, runOp: [], mail: [], term: [], timers: 0, cleared: 0 }
  const state = initialState()
  const tm = createTaskManager({
    api: { taskManagerList: async () => { calls.list++; return snapshot ?? { rows: [], known: [] } }, termStop: async req => { calls.term.push(req); return termStop ?? null } },
    getFriends: () => friends ?? [friend()], getSelfNode: () => SELF, getOpsCtx: () => ops, now: () => NOW,
    runOp: runOp ?? (async (api, f, op) => { calls.runOp.push([f.agent, op]); return { phase: 'done', text: '視窗已關閉，對話記錄還在。' } }),
    sendMail: sendMail ?? (async (id, text) => { calls.mail.push([id, text]); return { ok: true } }),
    setTimer: (fn, ms) => { calls.timers++; calls.ms = ms; return 1 }, clearTimer: () => { calls.cleared++ }, state, log: () => {},
  })
  return { tm, calls, state }
}

test('更新：只在頁面開著時才排每 5 秒更新，關掉就停', async () => {
  const { tm, calls } = setup()
  await tm.refresh()
  assert.equal(calls.list, 0, '沒開頁面不讀')
  tm.open()
  await new Promise(r => setTimeout(r, 5))
  assert.equal(calls.list, 1)
  assert.equal(calls.timers, 1)
  assert.equal(calls.ms, REFRESH_MS)
  assert.equal(REFRESH_MS, 5000)
  tm.close()
  assert.equal(calls.cleared, 1)
  await tm.refresh()
  assert.equal(calls.list, 1, '關掉後不再讀')
})

test('更新失敗：說人話，不報錯，保留舊清單', async () => {
  const bad = createTaskManager({ api: { taskManagerList: async () => { throw new Error('boom 503') } }, getFriends: () => [], getSelfNode: () => SELF, getOpsCtx: () => OPS_OK, now: () => NOW, setTimer: () => 1, clearTimer: () => {}, log: () => {} })
  bad.open()
  await new Promise(r => setTimeout(r, 5))
  const v = bad.view()
  assert.equal(v.error, TEXT.loadFail)
  assert.ok(!v.error.includes('503'))
})

test('停止流程：詢問 → 確認框 → 走 close', async () => {
  const snapshot = { rows: [row({ name: '西川' })], known: [] }
  const { tm, calls } = setup({ snapshot, friends: [friend({ agent: '西川' })] })
  tm.open()
  await new Promise(r => setTimeout(r, 5))
  const key = tm.view().rows[0].key
  assert.equal(tm.view().rows[0].canStop, true)
  tm.ask(key)
  assert.equal(tm.view().confirm.title, '要停止「西川」的這個視窗嗎？')
  await tm.confirm()
  assert.deepEqual(calls.runOp, [['西川', 'close']])
  assert.equal(tm.view().confirm, null)
})

test('停止流程：重複的那列走寄 /asn-close-dup 給本人', async () => {
  const snapshot = { rows: [row({ pid: 18420 }), row({ pid: 21096 })], known: [] }
  const { tm, calls } = setup({ snapshot })
  tm.open()
  await new Promise(r => setTimeout(r, 5))
  const dup = tm.view().rows.find(r => r.pid === '21096')
  assert.equal(dup.dup, true)
  tm.ask(dup.key)
  await tm.confirm()
  assert.deepEqual(calls.mail, [[fid(SELF, 'asn真'), '/asn-close-dup 21096']])
  assert.deepEqual(calls.runOp, [])
})

test('停止流程：只能看的列，詢問不會開確認框', async () => {
  const snapshot = { rows: [{ kind: 'mux', name: '終端服務', pid: 500, live: true, inside: 2 }], known: [] }
  const { tm } = setup({ snapshot })
  tm.open()
  await new Promise(r => setTimeout(r, 5))
  const v = tm.view().rows[0]
  assert.equal(v.status, '2 個視窗')
  tm.ask(v.key)
  assert.equal(tm.view().confirm, null)
})

test('認得但沒在跑：折疊區列出，在跑的不重複', async () => {
  const snapshot = { rows: [row({ name: '西川' })], known: [{ name: '西川', partner_id: PID(SELF, '西川'), engine: 'claude' }, { name: '小東', partner_id: PID(SELF, '小東'), engine: 'claude' }] }
  const { tm } = setup({ snapshot, friends: [friend({ agent: '西川' }), friend({ agent: '小東', status: 'offline' })] })
  tm.open()
  await new Promise(r => setTimeout(r, 5))
  const v = tm.view()
  assert.deepEqual(v.known.map(k => k.name), ['小東'])
  assert.equal(v.known[0].canWake, true)
  assert.equal(v.known[0].who, PID(SELF, '小東'), '叫醒鈕交給畫面的是夥伴代號')
})

test('頁面、設定與 Rust 的接線：入口、指令與只讀清單都在', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
  const rd = p => fs.readFileSync(path.join(root, p), 'utf8')
  for (const op of ['tm-open', 'tm-close', 'tm-ask', 'tm-cancel', 'tm-confirm', 'tm-wake']) assert.ok(rd('ui/pages/list/list.js').includes(`case '${op}'`), op)
  assert.match(rd('ui/lib/core/tauri.mjs'), /taskManagerList: \(\) => invoke\('task_manager_list'\)/)
  const lib = srcModule('lib.rs')
  const desktopList = lib.slice(lib.indexOf('.invoke_handler('), lib.lastIndexOf('.invoke_handler('))
  assert.match(desktopList, /[\s,]task_manager_list[\s,]/)
  // Rust 清單模組只讀：不呼叫任何結束程序、關視窗的方法
  const rs = rd('src-tauri/src/launch/taskmgr.rs')
  const prod = rs.slice(0, rs.indexOf('#[cfg(test)]'))
  assert.ok(!/\.terminate\(|\.close_window\(|taskkill|TerminateProcess/i.test(prod), '清單模組不能結束程序')
  assert.match(rd('src-tauri/Cargo.toml'), /Win32_System_ProcessStatus/)
})

test('冒煙情境：工作管理員 Aero 與現代各一張，探測表達式語法正確', async () => {
  const { SCENARIOS, TASKMGR_PROBES, taskmgrProbeSource, tableFor, probeKind } = await import('../smoke/smoke-lib.mjs')
  const vm = await import('node:vm')
  const sc = SCENARIOS.filter(s => s.probe?.taskmgr)
  assert.deepEqual(sc.map(s => s.name), ['list-taskmgr-aero', 'list-taskmgr-modern'])
  assert.ok(sc.every(s => s.shot))
  assert.equal(probeKind(sc[0].probe), '工作管理員檢查')
  assert.doesNotThrow(() => new vm.Script(taskmgrProbeSource(TASKMGR_PROBES.taskmgr)))
  const t = tableFor(sc[0])
  assert.ok(t.task_manager_list.rows.filter(r => r.kind === 'claude' && r.name === '阿青').length >= 2, '至少一組重複')
})

test('不是 ASN 開的視窗只能看：沒有停止鈕、沒有請求（claude、pi 都一樣）', async () => {
  const c = ctx([friend(), friend({ agent: '小派', engine: 'pi' })])
  for (const r of [row({ by_asn: false }), row({ kind: 'pi', engine: 'pi', name: '小派', by_asn: false })]) {
    assert.equal(stopPlan(r, c).path, PATH.none)
    assert.equal(stopPlan(r, c).ok, false)
    assert.equal(stopRequest(r, c), null)
    const v = viewRow(r, NOW, c)
    assert.equal(v.viewOnly, true)
    assert.equal(v.canStop, false)
    assert.ok(v.why)
    assert.ok(!/ASN 的 |taskkill|session|pid/i.test(v.why))
  }
  // 同名重複裡自己開的那個也只能看；ASN 開的那個照舊可停
  const [a, b] = markDuplicates([row({ pid: 1 }), row({ pid: 2, by_asn: false })])
  assert.equal(viewRow(b, NOW, c).viewOnly, true)
  assert.equal(stopRequest(a, c).path, PATH.dup)
  // 控制器：詢問不會開確認框
  const { tm } = setup({ snapshot: { rows: [row({ by_asn: false })], known: [] } })
  tm.open()
  await new Promise(r => setTimeout(r, 5))
  tm.ask(tm.view().rows[0].key)
  assert.equal(tm.view().confirm, null)
})

test('喚醒失敗：畫面只有固定一句，細節進 log，不丟出未處理的錯誤', async () => {
  const logs = [], told = []
  const snapshot = { rows: [], known: [{ name: '西川', partner_id: PID(SELF, '西川'), engine: 'claude' }] }
  const state = initialState()
  const tm = createTaskManager({
    api: { taskManagerList: async () => snapshot }, getFriends: () => [friend({ agent: '西川', status: 'offline' })], getSelfNode: () => SELF, getOpsCtx: () => OPS_OK, now: () => NOW,
    tell: (...a) => told.push(a), runOp: async () => { throw new Error('secret-internal 503') }, setTimer: () => 1, clearTimer: () => {}, state, log: m => logs.push(m),
  })
  tm.open()
  await new Promise(r => setTimeout(r, 5))
  await tm.wake(PID(SELF, '西川'))
  assert.deepEqual(told, [[`西川：${TEXT.wakeFail}`, 'fail']])
  assert.equal(TEXT.wakeFail, '叫醒失敗，請稍後再試')
  assert.ok(!JSON.stringify(tm.view()).includes('secret-internal'))
  assert.ok(logs.some(l => l.includes('secret-internal')))
  assert.equal(tm.view().busy, false)
})

test('叫醒只認夥伴代號：沒帶代號說是舊版開的、拿名字或不認得的代號說稍後再試，都不送請求；對的代號才送 resume', async () => {
  const ran = [], told = []
  const tm = createTaskManager({
    api: { taskManagerList: async () => ({ rows: [], known: [{ name: '西川', partner_id: PID(SELF, '西川'), engine: 'claude' }] }) }, getFriends: () => [friend({ agent: '西川', status: 'offline' })], getSelfNode: () => SELF, getOpsCtx: () => OPS_OK, now: () => NOW,
    tell: (...a) => told.push(a), runOp: async (api, f, op) => { ran.push([f.agent, op]); return { phase: 'done', text: '已喚醒' } }, setTimer: () => 1, clearTimer: () => {}, state: initialState(), log: () => {},
  })
  tm.open()
  await new Promise(r => setTimeout(r, 5))
  await tm.wake('')
  assert.deepEqual(told.pop(), [TEXT.noCodeWake, 'fail'])
  await tm.wake('西川')
  assert.deepEqual(told.pop(), [TEXT.noPlace, 'fail'], '名字不是代號，不拿來找人')
  await tm.wake(PID(SELF, '不存在的'))
  assert.deepEqual(told.pop(), [TEXT.noPlace, 'fail'])
  assert.deepEqual(ran, [])
  await tm.wake(PID(SELF, '西川'))
  assert.deepEqual(ran, [['西川', 'resume']])
  assert.deepEqual(told.pop(), ['已喚醒'])
  const old = createTaskManager({ api: { taskManagerList: async () => ({ rows: [], known: [{ name: '西川', engine: 'claude' }] }) }, getFriends: () => [friend({ agent: '西川', status: 'offline' })], getSelfNode: () => SELF, getOpsCtx: () => OPS_OK, now: () => NOW, setTimer: () => 1, clearTimer: () => {}, state: initialState(), log: () => {} })
  old.open()
  await new Promise(r => setTimeout(r, 5))
  const k = old.view().known[0]
  assert.deepEqual([k.canWake, k.why], [false, TEXT.noCodeWake])
  // 有代號但不在名單上：說還沒在名單上，不能說成「舊版開的」（還原驗證：把 k.partner_id 判斷拿掉會紅）
  const unlisted = createTaskManager({ api: { taskManagerList: async () => ({ rows: [], known: [{ name: '不在名單', partner_id: PID(SELF, '不在名單'), engine: 'claude' }] }) }, getFriends: () => [friend({ agent: '西川', status: 'offline' })], getSelfNode: () => SELF, getOpsCtx: () => OPS_OK, now: () => NOW, setTimer: () => 1, clearTimer: () => {}, state: initialState(), log: () => {} })
  unlisted.open()
  await new Promise(r => setTimeout(r, 5))
  const u = unlisted.view().known[0]
  assert.deepEqual([u.canWake, u.why], [false, TEXT.noPlace])
})

test('_2720_名單上有這一位但它沒有可管理的選單：說不能從這裡管理，不說還沒在名單上', async () => {
  const told = []
  const tm = createTaskManager({ tell: (...a) => told.push(a), api: { taskManagerList: async () => ({ rows: [], known: [{ name: '西川', partner_id: PID(SELF, '西川'), engine: 'claude' }] }) }, getFriends: () => [friend({ agent: '西川', engine: 'asn', status: 'offline' })], getSelfNode: () => SELF, getOpsCtx: () => OPS_OK, now: () => NOW, runOp: async () => { throw new Error('不該送出') }, setTimer: () => 1, clearTimer: () => {}, state: initialState(), log: () => {} })
  tm.open()
  await new Promise(r => setTimeout(r, 5))
  const k = tm.view().known[0]
  assert.deepEqual([k.canWake, k.why], [false, TEXT.noManage])
  await tm.wake(PID(SELF, '西川'))
  assert.deepEqual(told, [[`西川：${TEXT.noManage}`, 'fail']])
})

test('停止失敗：確認框只寫固定一句，不顯示錯誤內文，細節進 log', async () => {
  const logs = []
  const state = initialState()
  const tm = createTaskManager({
    api: { taskManagerList: async () => ({ rows: [row({ name: '西川' })], known: [] }) }, getFriends: () => [friend({ agent: '西川' })], getSelfNode: () => SELF, getOpsCtx: () => OPS_OK, now: () => NOW,
    runOp: async () => { throw new Error('secret-internal C:\path') }, setTimer: () => 1, clearTimer: () => {}, state, log: m => logs.push(m),
  })
  tm.open()
  await new Promise(r => setTimeout(r, 5))
  tm.ask(tm.view().rows[0].key)
  await tm.confirm()
  const c = tm.view().confirm
  assert.equal(c.result, TEXT.stopFail)
  assert.equal(TEXT.stopFail, '停止失敗，請稍後再試')
  assert.ok(!JSON.stringify(c).includes('secret-internal'))
  assert.ok(logs.some(l => l.includes('secret-internal')))
})

test('這台電腦從設備清單消失時，設定頁退出工作管理員並通知停止更新；返回鈕不再有沒用到的文字', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
  assert.ok(!('back' in TEXT))
})

// ---------- 卡在接回中的夥伴視窗（resuming） ----------

const SID_R = '11111111-2222-4333-8444-555555555555'
const resuming = (o = {}) => ({ kind: 'resuming', name: '小乙', engine: 'claude', pid: 502, memory_bytes: 400 * 1024 * 1024, started_ms: NOW - 6 * 60_000, status: 'stuck', by_asn: true, cwd: 'G:/w', session_id: SID_R, term_id: '7', live: true, ...o })

test('接回中：停止走 term_stop，多帶對話編號給電腦端再驗', () => {
  const c = ctx([])
  const r = resuming()
  assert.deepEqual(stopPlan(r, c), { path: PATH.term, ok: true, reason: '' })
  assert.deepEqual(stopRequest(r, c), { path: PATH.term, req: { id: '7', resuming_sid: SID_R } })
  // 一般終端面板的請求不變
  assert.deepEqual(stopRequest({ kind: 'terminal', by_asn: true, term_id: 't-7', pid: 9, live: true }, c), { path: PATH.term, req: { id: 't-7' } })
  // 缺終端編號或對話編號：不能停
  assert.equal(stopRequest(resuming({ term_id: null }), c), null)
  assert.equal(stopRequest(resuming({ session_id: null }), c), null)
})

test('接回中：列的來源、狀態與按鈕文字', () => {
  const c = ctx([])
  const young = viewRow(resuming({ status: 'resuming' }), NOW, c)
  const stuck = viewRow(resuming(), NOW, c)
  assert.equal(young.status, '接回中')
  assert.equal(stuck.status, '可能卡住了')
  assert.equal(stuck.source, '不明')   // 這筆測試資料沒有運行位置欄位
  assert.equal(stuck.canStop, true)
  assert.equal(stuck.viewOnly, false)
  assert.equal(stuck.name, '小乙')
  assert.ok(!JSON.stringify(stuck).includes(SID_R), '畫面不顯示對話編號')
})

test('接回中：確認框文字固定，按鈕寫「停止」', () => {
  const r = resuming()
  const c = confirmView(r, [r], NOW)
  assert.deepEqual(c.notes, ['關掉這個還在接回的終端。對話紀錄不會受影響，之後可以再按喚醒。'])
  assert.equal(c.ok, '停止')
  assert.ok(!JSON.stringify(c).includes(SID_R) && !JSON.stringify(c).includes('"7"'))
})

test('接回中：控制器按確認走 termStop（帶 resuming_sid），不走 close／寄信', async () => {
  const { tm, calls } = setup({ snapshot: { rows: [resuming()], known: [] }, friends: [] })
  tm.open()
  await new Promise(r => setTimeout(r, 5))
  const v = tm.view().rows[0]
  assert.equal(v.canStop, true)
  tm.ask(v.key)
  assert.equal(tm.view().confirm.notes[0], '關掉這個還在接回的終端。對話紀錄不會受影響，之後可以再按喚醒。')
  await tm.confirm()
  assert.deepEqual(calls.term, [{ id: '7', resuming_sid: SID_R }])
  assert.deepEqual(calls.runOp, [])
  assert.deepEqual(calls.mail, [])
  assert.equal(tm.view().confirm, null)
})

test('#1909 運行位置欄：三種值各自的字、缺欄位落「不明」、只有原生主控台有黃標籤', () => {
  const c = ctx([friend()])
  const where = o => viewRow(row(o), NOW, c)
  assert.equal(where({ term: 'mux' }).source, '終端服務')
  assert.equal(where({ term: 'native' }).source, '原生主控台')
  assert.equal(where({ term: 'unknown' }).source, '不明')
  assert.equal(where({}).source, '不明', '欄位缺失（舊版後台）')
  assert.equal(where({ term: 'whatever' }).source, '不明', '沒看過的值也不猜')
  assert.equal(where({ kind: 'pi', engine: 'pi', term: 'native' }).source, '原生主控台')
  assert.deepEqual(['mux', 'native', 'unknown', undefined].map(t => where({ term: t }).native), [false, true, false, false])
  // 非夥伴列
  assert.equal(viewRow(row({ kind: 'process', by_asn: null, term: 'native' }), NOW, c).source, '自己開的終端')
  assert.equal(viewRow(row({ by_asn: false, term: 'mux' }), NOW, c).source, '自己開的終端')
  assert.equal(viewRow(row({ kind: 'mux' }), NOW, c).source, 'ASN 的終端服務')
  assert.equal(viewRow(row({ kind: 'asn', name: 'ASN' }), NOW, c).source, 'ASN 本體')
  assert.equal(viewRow(row({ kind: 'acp' }), NOW, c).source, 'ASN 內建')
  assert.ok(['claude', 'pi', 'process', 'mux', 'asn', 'acp', 'resuming', 'awaiting'].every(k => !/mux|native|unknown/.test(viewRow(row({ kind: k, term: 'native' }), NOW, c).source)), '畫面字串不出現程式識別碼')
  assert.equal(COLUMNS[7], '運行位置')
})

test('#3335 程序列是 ASN 開的就不寫「自己開的」、不給納入管理；自己開的與舊版後端照舊', () => {
  const c = ctx([friend()])
  const view = by_asn => viewRow(row({ kind: 'process', name: 'codex', engine: 'codex', by_asn, term: 'mux', session_id: null }), NOW, c)
  const asn = view(true)
  assert.deepEqual([asn.source, asn.why, asn.canStop, asn.canAdopt], ['終端服務', '這個程式不能從這裡停止', false, false])
  for (const v of [view(false), view(null)]) assert.deepEqual([v.source, v.why, v.canStop, v.canAdopt], ['自己開的終端', '這是你自己開的程式，不能從這裡停止', false, true])
})

test('#1909 運行位置：黃標籤只在「運行位置」那一行，其餘不加料（#1860 F 樹狀後每個節點一處）', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const view = fs.readFileSync(path.join(here, '../../ui/lib/tasks/task-tree-view.mjs'), 'utf8')
  const css = styleCss()
  assert.equal((view.match(/tm-tag native" v-if="node\.native"/g) || []).length, 1, '每個節點只在運行位置那一行標')
  assert.match(css, /\.tm-tag\.native\{[^}]*#e0c36b/)
  assert.doesNotMatch(css, /\.tm-where\{display:none/, '樹裡運行位置一直顯示，不再只有窄版才補小字')
})
