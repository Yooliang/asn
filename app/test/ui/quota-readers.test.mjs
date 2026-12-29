// 額度來源與查詢代碼（todo-next-193）
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { QUOTA_TEXT, createQuotaReaders, normalizeReaders, quotaReadersView, shareKey } from '../../ui/lib/account/quota-readers.mjs'
import { SETTING_OPS, SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { AsnDeviceDesk } from '../../ui/parts/device-desk.mjs'
import { rosterQuota, rosterView } from '../../ui/lib/account/account-roster.mjs'
import { host as bootHost, setHost } from '../../ui/lib/core/host.mjs'
import { invoke as exitInvoke } from '../../ui/lib/core/tauri.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const SECRET = 'test-key-value'
const CODE = 'a'.repeat(64)
const off = { grok: false, agy: false, minimax: [], minimax_supported: true, status: {} }

function make(answers = {}) {
  const calls = []
  const logs = []
  const changed = []
  const copied = []
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    const a = answers[cmd]
    if (a instanceof Error) throw a
    return typeof a === 'function' ? a(args) : a ?? off
  }
  const ui = createQuotaReaders({ invoke, onShareChanged: () => changed.push(1), clipboard: async t => { copied.push(t) }, log: (...x) => logs.push(x) })
  return { ui, calls, logs, changed, copied }
}

test('預設全關；Rust 回的形狀不對也是全關', () => {
  for (const v of [null, undefined, 'x', {}, { grok: 'yes', agy: 1, minimax: 'x' }]) {
    const r = normalizeReaders(v)
    assert.equal(r.grok, false)
    assert.equal(r.agy, false)
    assert.deepEqual(r.minimax, [])
  }
  const { ui } = make()
  assert.equal(ui.state.grok, false)
  assert.equal(ui.state.agy, false)
})

test('失敗原因留在畫面；每個 MiniMax 帳號各自的狀態', () => {
  const r = normalizeReaders({ grok: true, status: { grok: '登入失效，要重新登入', minimax: { 'm@x.test': '連線失敗' } }, minimax: [{ email: 'm@x.test', has_key: true }, { email: 'n@x.test', has_key: false }] })
  assert.equal(r.status.grok, '登入失效，要重新登入')
  assert.deepEqual(r.minimax, [{ email: 'm@x.test', hasKey: true, status: '連線失敗' }, { email: 'n@x.test', hasKey: false, status: '' }])
})

test('MiniMax key 交給 Rust 後不留在狀態、快照、訊息', async () => {
  const { ui, calls, logs } = make({ quota_minimax_add: { ...off, minimax: [{ email: 'm@x.test', has_key: true }] } })
  assert.equal(await ui.addMinimax({ email: ' m@x.test ', key: ` ${SECRET} ` }), true)
  assert.deepEqual(calls[0], ['quota_minimax_add', { email: 'm@x.test', key: SECRET }])
  assert.ok(!JSON.stringify(ui.state).includes(SECRET))
  assert.ok(!JSON.stringify(quotaReadersView(ui.state)).includes(SECRET))
  assert.ok(!JSON.stringify(logs).includes(SECRET))
  assert.equal(ui.state.msg, QUOTA_TEXT.added)
})

test('MiniMax：沒填不送；滿 2 個不送；存失敗的訊息不含 key', async () => {
  const { ui, calls } = make()
  assert.equal(await ui.addMinimax({ email: '', key: SECRET }), false)
  assert.equal(await ui.addMinimax({ email: 'm@x.test', key: ' ' }), false)
  assert.equal(calls.length, 0)
  assert.equal(ui.state.msg, QUOTA_TEXT.failInput)
  const full = make({ quota_readers_get: { ...off, minimax: [{ email: 'a@x.test' }, { email: 'b@x.test' }] } })
  await full.ui.load()
  assert.equal(await full.ui.addMinimax({ email: 'c@x.test', key: SECRET }), false)
  assert.equal(full.ui.state.msg, QUOTA_TEXT.failFull)
  const bad = make({ quota_minimax_add: new Error('無法存入憑證管理員') })
  assert.equal(await bad.ui.addMinimax({ email: 'm@x.test', key: SECRET }), false)
  assert.equal(bad.ui.state.msg, QUOTA_TEXT.failGeneric)
  assert.ok(!JSON.stringify(bad.logs).includes(SECRET))
})

test('MiniMax：系統金鑰圈鎖著時講要解鎖，不叫人等一下再試', async () => {
  const said = /"(\[[a-z:_]+\]) \{why\}"/.exec(srcModule('quota/quota_readers.rs'))?.[1]
  const restore = bootHost
  setHost({ invoke: async () => { throw `${said} 系統金鑰庫鎖著，請解鎖後再試` } })
  const err = await exitInvoke('quota_minimax_add', {}).catch(e => e).finally(() => setHost(restore))
  const locked = make({ quota_minimax_add: err })
  assert.equal(await locked.ui.addMinimax({ email: 'm@x.test', key: SECRET }), false)
  assert.equal(locked.ui.state.msg, QUOTA_TEXT.failLocked)
  assert.match(QUOTA_TEXT.failLocked, /解鎖後再按一次「加入」/)
})

test('移除要按兩次', async () => {
  const { ui, calls } = make()
  assert.equal(await ui.removeMinimax('m@x.test'), false)
  assert.equal(calls.length, 0)
  assert.equal(ui.state.confirm, 'minimax\nm@x.test')
  assert.equal(await ui.removeMinimax('m@x.test'), true)
  assert.deepEqual(calls[0], ['quota_minimax_remove', { email: 'm@x.test' }])
})

test('第一次產生代碼直接做；代碼顯示到關掉為止，關掉就讀不回來', async () => {
  const { ui, calls, changed, copied } = make({ quota_share_create: { ok: true, code: CODE } })
  assert.equal(await ui.share({ vendor: 'claude', account: 'a@x.test', shared: false }), true)
  assert.deepEqual(calls[0], ['quota_share_create', { vendor: 'claude', account: 'a@x.test' }])
  assert.deepEqual(ui.state.code, { key: shareKey('claude', 'a@x.test'), value: CODE })
  assert.equal(changed.length, 1, '要重讀列表，才看得到已開放')
  await ui.copyCode()
  assert.deepEqual(copied, [CODE])
  assert.equal(ui.state.copied, true)
  ui.closeCode()
  assert.equal(ui.state.code, null)
  assert.ok(!JSON.stringify(quotaReadersView(ui.state)).includes(CODE))
})

test('重新產生、撤銷都要按兩次；撤銷收掉畫面上的代碼', async () => {
  const { ui, calls } = make({ quota_share_create: { ok: true, code: CODE }, quota_share_revoke: { ok: true } })
  const a = { vendor: 'claude', account: 'a@x.test', shared: true }
  assert.equal(await ui.share(a), false)
  assert.equal(calls.length, 0)
  assert.equal(await ui.share(a), true)
  assert.ok(ui.state.code)
  assert.equal(await ui.unshare(a), false)
  assert.equal(calls.length, 1)
  assert.equal(await ui.unshare(a), true)
  assert.equal(calls[1][0], 'quota_share_revoke')
  assert.equal(ui.state.code, null)
})

test('代碼失敗：畫面是白話，細節進主控台；沒回代碼不算成功', async () => {
  const net = make({ quota_share_create: new Error('quota_share_create HTTP 404 not_found') })
  assert.equal(await net.ui.share({ vendor: 'claude', account: 'a@x.test' }), false)
  assert.equal(net.ui.state.shareMsg.text, QUOTA_TEXT.failShare)
  assert.ok(!net.ui.state.shareMsg.text.includes('HTTP'))
  assert.equal(net.logs.length, 1)
  const login = make({ quota_share_create: new Error('尚未登入，無法變更查詢代碼') })
  await login.ui.share({ vendor: 'claude', account: 'a@x.test' })
  assert.equal(login.ui.state.shareMsg.text, QUOTA_TEXT.failLogin)
  const empty = make({ quota_share_create: { ok: true } })
  assert.equal(await empty.ui.share({ vendor: 'claude', account: 'a@x.test' }), false)
  assert.equal(empty.ui.state.code, null)
})

test('畫面文字：agy 帳號判斷、key 不再顯示、代碼只顯示一次都寫明；沒有內部名稱', () => {
  assert.ok(!('agyShort' in QUOTA_TEXT), '沒有開關就不放說明')
  assert.ok(!('agyNote' in QUOTA_TEXT),'#2111 ④ 拿掉解釋系統原理的長說明')
  assert.ok(!('agyAccount' in QUOTA_TEXT) && !('agyNoAccount' in QUOTA_TEXT), '不再顯示「算在哪個帳號」')
  assert.match(QUOTA_TEXT.minimaxNote, /不會再顯示/)
  assert.match(QUOTA_TEXT.codeOnce, /只顯示這一次/)
  assert.match(QUOTA_TEXT.codeOnce, /只能重新產生/)
  assert.ok(!('note' in QUOTA_TEXT), '#2111 拿掉標題下「都是關的…」那句')
  const all = Object.values(QUOTA_TEXT).filter(v => typeof v === 'string').join('\n')
  assert.doesNotMatch(all, /relay|supabase|rpc|hash|雜湊|憑證管理員|HTTP|API/i)
  assert.doesNotMatch(all, /agy/i)
})

test('設定頁：指令都在清單；key 欄位是密碼欄且只綁元件內部；樞紐接得住', () => {
  const ops = ['quota-refresh','quota-mm-add', 'quota-mm-remove', 'quota-share', 'quota-unshare', 'quota-copy', 'quota-close']
  const list = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  // 設定指令的畫面一部分搬進 AsnDeviceDetail（#1763 C7b-1）：兩個檔一起看
  const panel = fs.readFileSync(new URL('../../ui/lib/settings/settings-panel.mjs', import.meta.url), 'utf8') + fs.readFileSync(new URL('../../ui/parts/device-detail.mjs', import.meta.url), 'utf8') + fs.readFileSync(new URL('../../ui/parts/device-desk.mjs', import.meta.url), 'utf8')
  for (const op of ops) {
    assert.ok(SETTING_OPS.includes(op), op)
    assert.ok(panel.includes(`act('${op}'`), `${op} 元件`)
    assert.ok(list.includes(`case '${op}':`), `${op} 樞紐`)
  }
  const both = SettingsPanel.template + AsnDeviceDetail.template + AsnDeviceDesk.template
  assert.match(AsnDeviceDesk.template, /type="password"[^>]*autocomplete="off"/)
  assert.doesNotMatch(both.replaceAll('st.quotaReaders.code.key', '').replaceAll('st.quotaReaders.shareMsg.key', ''), /(?:st\.quotaReaders|\bquota)\.[a-zA-Z.]*key\b/i, '快照裡沒有 MiniMax key')
})

test('電腦版註冊了四個設定指令與兩個代碼指令', () => {
  const lib = srcModule('lib.rs')
  const at = [...lib.matchAll(/\.invoke_handler\(/g)].map(m => m.index)
  const desktop = lib.slice(at[0], at[1])
  for (const c of ['quota_readers_get', 'quota_readers_set', 'quota_minimax_add', 'quota_minimax_remove', 'quota_share_create', 'quota_share_revoke']) {
    assert.match(desktop, new RegExp(`[\\s,]${c}[\\s,]`), c)
  }
})

const NOW = Date.parse('2026-11-05T00:00:00Z')
const AT = '2026-11-04T23:50:00Z'
const RESET = '2026-11-06T00:00:00Z'

test('我的帳號：MiniMax 有名稱、讀得到窗，Grok 的窗也顯示；舊資料沒有窗照舊', () => {
  const v = rosterView({ accounts: [
    { vendor: 'minimax', account: 'm@x.test', plan: '', windows: [{ name: 'five_hour', left_pct: 80, resets_at: RESET, read_at: AT }], nodes: [{ node: 'W', current: true }], seen_at: AT, shared: true },
    { vendor: 'grok', account: 'g@x.test', plan: '', windows: [{ name: 'weekly', left_pct: 47, resets_at: RESET, read_at: AT }], nodes: [{ node: 'W', current: true }], seen_at: AT },
  ] }, { now: NOW })
  assert.deepEqual(v.vendors.filter(x => x.accounts.length).map(x => [x.key, x.label]), [['grok', 'Grok'], ['minimax', 'MiniMax']], '#3835 六家框都在，有帳號的這兩組')
  assert.equal(v.vendors.length, 6)
  assert.equal(v.vendors[4].accounts[0].shared, true)
  assert.equal(v.vendors[3].accounts[0].shared, false)
  assert.match(v.vendors[4].accounts[0].quota.text, /5 小時剩 80%/)
  assert.match(v.vendors[3].accounts[0].quota.text, /每週剩 47%/)
  const none = rosterQuota({ vendor: 'grok', account: 'g@x.test', windows: [], nodes: [], seen_at: AT }, { now: NOW })
  assert.equal(none.known, false)
})

test('MiniMax 不會因為舊表沒有它就標成沒有設備在回報', () => {
  const q = rosterQuota({ vendor: 'minimax', account: 'm@x.test', windows: [{ name: 'weekly', left_pct: 50, read_at: AT }], nodes: [], seen_at: AT }, { now: NOW })
  assert.equal(q.gone, false)
})

test('Claude 額外帳號：預設關；形狀不對不算開；沒有讀取就不算換新開著', () => {
  assert.equal(normalizeReaders({}).extra, false)
  assert.equal(normalizeReaders({}).extraRefresh, false)
  assert.equal(normalizeReaders({ extra_claude: 'yes', extra_claude_refresh: 'yes' }).extraRefresh, false)
  assert.equal(normalizeReaders({ extra_claude: false, extra_claude_refresh: true }).extraRefresh, false)
  const r = normalizeReaders({ extra_claude: true, extra_claude_refresh: true, extra_claude_dirs: [{ name: 'a', status: '登入失效，要重新登入' }, { name: 'b' }, null] })
  assert.equal(r.extraRefresh, true)
  assert.deepEqual(r.extraDirs, [{ name: 'a', status: '登入失效，要重新登入' }, { name: 'b', status: '' }])
})

test('自動換新：打開要按兩次，關閉一次', async () => {
  const { ui, calls } = make()
  assert.equal(await ui.setRefresh(true), false)
  assert.equal(calls.length, 0)
  assert.equal(ui.state.confirm, 'refresh')
  await ui.setRefresh(true)
  assert.deepEqual(calls[0], ['quota_readers_set', { source: 'extra_claude_refresh', on: true }])
  await ui.setRefresh(false)
  assert.deepEqual(calls[1], ['quota_readers_set', { source: 'extra_claude_refresh', on: false }])
})

test('自動換新的文字寫明只能有一個程式在換，以及失敗不再試；沒有資料夾路徑與內部名稱', () => {
  assert.match(QUOTA_TEXT.refreshWarn, /只能有一個程式在換新/)
  assert.match(QUOTA_TEXT.refreshWarn, /被登出/)
  assert.match(QUOTA_TEXT.refreshStopped, /不會再試/)
  for (const t of [QUOTA_TEXT.refreshNote, QUOTA_TEXT.refreshWarn, QUOTA_TEXT.refreshStopped]) {
    assert.doesNotMatch(t, /\.claude|token|OAuth|refresh/i)
  }
})

test('設定頁（#2111 ④）：沒有額外帳號的人，「這台讀額度」裡看不到「讀 Claude 額外帳號」那一列（說明要有額外帳號才出現）', () => {
  const t = AsnDeviceDesk.template   // 讀額度各列在 AsnDeviceDesk（#3494 從 AsnDeviceDetail 搬來）
  assert.match(t, /<li class="dv-qrow" data-reader="claude" v-if="quota\.extraDirs\.length">/)
  assert.doesNotMatch(t, /dv-qsw/, '讀額度沒有開關')
})

test('自動換新的風險：按「確認打開」之前一定看得到（在按鈕之前）；平常收在可展開的說明裡', () => {
  assert.equal(QUOTA_TEXT.refreshRisk, '這是非公開的登入方式，可能隨時失效，也可能不符合服務條款；失效時要重新登入。')
  const t = AsnDeviceDesk.template   // 讀額度各列在 AsnDeviceDesk（#3494 從 AsnDeviceDetail 搬來）
  const confirm = t.indexOf(`<template v-if="quota.confirm === 'refresh'">`)
  const risk = t.indexOf('QUOTA_TEXT.refreshRisk', confirm)
  const button = t.indexOf("act('quota-refresh'")
  assert.ok(confirm > 0 && confirm < risk && risk < button, '確認打開的當下，風險在按鈕之前')
  const more = t.indexOf('<details>', button)
  assert.ok(more > 0 && t.indexOf('QUOTA_TEXT.refreshRisk', more) > more, '說明裡也有風險')
})

test('登入過期的原因：後端組好完整一句，設定頁原樣畫出，額外帳號那行不再重複加資料夾名（#1184）', () => {
  assert.match(AsnDeviceDesk.template, /v-for="d in quota\.extraDirs\.filter\(x => x\.status\)" :key="d\.name" :text="d\.status"/)
  assert.doesNotMatch(AsnDeviceDesk.template, /\{\{ d\.name \}\}：/)
  const r = normalizeReaders({ ...off, extra_claude_dirs: [{ name: 'a', status: 'Claude（a）登入已過期，請重新登入這個帳號' }] })
  assert.deepEqual(r.extraDirs, [{ name: 'a', status: 'Claude（a）登入已過期，請重新登入這個帳號' }])
  const g = normalizeReaders({ ...off, status: { grok: 'Grok 登入已過期，請在這台開一次 Grok 或重新登入', agy: 'Gemini 登入已過期，請在這台開一次 agy 或重新登入' } })
  assert.match(g.status.grok, /^Grok 登入已過期/)
  assert.match(g.status.agy, /^Gemini 登入已過期/)
})

test('設定頁：Gemini 自動讀取，沒有開關也沒有說明，讀不到的原因照舊顯示', () => {
  const t = AsnDeviceDesk.template   // 讀額度各列在 AsnDeviceDesk（#3494 從 AsnDeviceDetail 搬來）
  assert.ok(!t.includes("source: 'agy'"), '不放開關')
  assert.ok(!t.includes('agyShort') && !('agyShort' in QUOTA_TEXT), '不放說明')
  assert.match(t, /:text="quota\.status\.agy"/)
})

test('加入 MiniMax 後自己回來看結果：key 被拒就顯示，不用重開畫面；沒事看幾次就停', async () => {
  const mail = 'm@x.test'
  const listed = status => ({ ...off, minimax: [{ email: mail, has_key: true }], status: { minimax: status ? { [mail]: status } : {} } })
  for (const [answers, looks] of [[['', 'MiniMax 不接受這把 key，請移除後重新加入'], 2], [[''], 6]]) {
    const waits = []
    let n = 0
    const invoke = async cmd => (cmd === 'quota_minimax_add' ? listed('') : listed(answers[Math.min(n++, answers.length - 1)]))
    const ui = createQuotaReaders({ invoke, later: fn => waits.push(fn), log: () => {} })
    assert.equal(await ui.addMinimax({ email: 'M@x.test', key: SECRET }), true)
    assert.deepEqual(ui.state.minimaxTry, { n: 1, email: 'M@x.test', ok: true })
    while (waits.length) await waits.shift()()
    assert.equal(n, looks)
    assert.equal(ui.state.minimax[0].status, answers.at(-1))
    assert.equal(ui.state.msg, answers.at(-1) ? '' : QUOTA_TEXT.added)
  }
})
