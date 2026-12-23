// #2731 用量列「重新起算」的純邏輯：數字進位、日期寫法、roster 轉換、usageView 三種夥伴（沒按過／按過／舊後台）、就地確認狀態機、送出與三種結果。
// 日期都用「本機時區的年月日時分」組出來（不寫死 UTC、不用真時鐘），所以在任何時區都一樣。畫面元件與 ChatPane 的測試在 usage-since-ui-2731.test.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { COUNT_CAP_TEXT, clockText, dayText, formatTokenCount, stampFull } from '../../ui/lib/usage/usage-format.mjs'
import { SINCE_CONFIRM_MS, SINCE_MIN_GAP_MS, buildSinceBody, createSinceFlow, runSince, sinceErrorKind } from '../../ui/lib/usage/usage-since.mjs'
import { USAGE_TEXT, usageView } from '../../ui/lib/usage/usage-model.mjs'
import { USAGE_SINCE_TEXT } from '../../ui/lib/notice/plain-errors.mjs'
import { usageOf } from '../../ui/lib/roster/roster.mjs'

const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime()
const NOW = at(2026, 12, 5, 15, 0)
const U = (o = {}) => ({ has: true, account: null, ctxPct: null, compact: 2, compactLimit: 4, tokens: { total: 1_680_000, here: 410_000, before: 1_270_000, sub: 90_000, cacheRead: 37_770_000 }, ageSec: 60, device: '工作機', calc: 'idle', calcError: '', ...o })
const F = (u = U(), o = {}) => ({ id: 'M1/p1', node: 'M1', engine: 'claude', contextPct: 62, partnerId: 'p_' + 'a'.repeat(20), usage: u, ...o })
const V = (u, o = {}) => usageView(F(u), { now: NOW, ...o })

test('數字進位：不到 1 萬照寫；1 萬起「萬」；滿 1 萬萬換「億」；再滿一萬換「兆」；單位內小於 100 多一位小數、100 以上取整數、.0 不寫', () => {
  const cases = [[0, '0'], [9_876, '9,876'], [9_999, '9,999'], [10_000, '1 萬'], [12_340, '1.2 萬'], [10_500, '1.1 萬'], [99_000, '9.9 萬'], [100_000, '10 萬'], [1_234_567, '123 萬'], [1_680_000, '168 萬'], [37_770_000, '3,777 萬'],
    [100_000_000, '1 億'], [123_000_000, '1.2 億'], [1_230_000_000, '12.3 億'], [12_300_000_000, '123 億'], [1_234_000_000_000, '1.2 兆'], [123_456_000_000_000, '123 兆'], [1_234_000_000_000_000, '1,234 兆']]
  for (const [n, want] of cases) assert.equal(formatTokenCount(n), want, String(n))
  assert.equal(formatTokenCount(12_000_000_000), '120 億'); assert.equal(formatTokenCount(10_000_000), '1,000 萬', '一千萬還是「萬」，不是「0.1 億」')
})

test('數字進位邊界：四捨五入後滿一萬就換下一級（9,999.5 萬→1 億）、99.95 進位成 100、兆封頂「9,999 兆+」、負數／NaN／非數字／無限大回空字串', () => {
  assert.equal(formatTokenCount(99_995_000), '1 億', '9,999.5 萬 進位成 1 億'); assert.equal(formatTokenCount(99_994_000), '9,999 萬'); assert.equal(formatTokenCount(99_999_999), '1 億')
  assert.equal(formatTokenCount(999_500), '100 萬', '99.95 萬 進位成 100（取整數那一檔）'); assert.equal(formatTokenCount(999_400), '99.9 萬')
  assert.equal(formatTokenCount(999_950_000_000), '1 兆', '9,999.5 億 進位成 1 兆'); assert.equal(formatTokenCount(999_940_000_000), '9,999 億'); assert.equal(formatTokenCount(9_999_500_000_000), '10 兆', '兆也是小於 100 多一位小數，四捨五入成 10')
  assert.equal(formatTokenCount(9_999_400_000_000_000), '9,999 兆'); assert.equal(formatTokenCount(9_999_500_000_000_000), COUNT_CAP_TEXT); assert.equal(formatTokenCount(10 ** 16), COUNT_CAP_TEXT); assert.equal(formatTokenCount(1e30), '9,999 兆+')
  for (const bad of [-1, -0.5, NaN, Infinity, -Infinity, null, undefined, '5', {}]) assert.equal(formatTokenCount(bad), '', String(bad))
  assert.equal(formatTokenCount(9_999.9), '9,999', '小數先去尾')
})

test('日期寫法（只在明細裡，條上不寫日期）：「12/5 14:10」；跨年只寫日期；只有日期「11/20」', () => {
  assert.equal(stampFull(at(2026, 12, 5, 14, 10), NOW), '12/5 14:10'); assert.equal(stampFull(at(2026, 1, 3, 0, 7), NOW), '1/3 00:07'); assert.equal(stampFull(at(2025, 11, 20, 14, 10), NOW), '2025/11/20')
  assert.equal(dayText(at(2026, 11, 20, 3), NOW), '11/20'); assert.equal(dayText(at(2025, 11, 20, 3), NOW), '2025/11/20')
  assert.equal(clockText(at(2026, 12, 5, 14, 10)), '14:10')
  for (const bad of [null, undefined, NaN, 0, -5, '2026-12-05']) { assert.equal(stampFull(bad, NOW), ''); assert.equal(dayText(bad, NOW), ''); assert.equal(clockText(bad), '') }
})

test('roster：first_at／since_at 是 ISO 字串→毫秒、since_total 是非負數字；缺、null、格式不對一律 null（舊後台＝全 null）', () => {
  const iso = '2026-12-05T06:10:12.345678+00:00'
  const u = usageOf({ compact: 1, total: 100, first_at: '2026-11-20T01:00:00Z', since_at: iso, since_total: 40 })
  assert.equal(u.firstAt, Date.parse('2026-11-20T01:00:00Z')); assert.equal(u.sinceAt, Date.parse(iso)); assert.equal(u.sinceTotal, 40)
  const none = usageOf({ compact: 1, total: 100 })
  assert.deepEqual([none.firstAt, none.sinceAt, none.sinceTotal], [null, null, null], '舊後台沒帶這三個欄位')
  const nulls = usageOf({ compact: 1, total: 100, first_at: null, since_at: null, since_total: null })
  assert.deepEqual([nulls.firstAt, nulls.sinceAt, nulls.sinceTotal], [null, null, null], '新後台沒按過：全是 null，也不缺欄位')
  const bad = usageOf({ compact: 1, total: 100, first_at: 'not a date', since_at: 12345, since_total: -3 })
  assert.deepEqual([bad.firstAt, bad.sinceAt, bad.sinceTotal], [null, null, null], '亂格式不信')
  assert.equal(usageOf({ compact: 1, total: 100, since_total: 0 }).sinceTotal, 0, '起算後的量真的是 0 要留著（不是沒有）')
})

test('usageView 後台舊版（沒有起算欄位）：條與明細維持原樣，不寫「自…起」、沒有旗子', () => {
  const v = V(U())
  assert.equal(v.tokens.text, '168 萬'); assert.equal(v.tokens.note, undefined, '條上沒有小字這個欄位')
  assert.deepEqual(v.tokens.rows.map(r => [r.label, r.value, !!r.flag]), [['這位夥伴合計', '168 萬', false], ['本視窗', '41 萬', false], ['其中子代理', '9 萬', false], ['之前的視窗', '127 萬', false]])
  assert.equal(v.since.set, false); assert.equal(v.since.head, ''); assert.doesNotMatch(JSON.stringify(v.tokens), /自 |起/)
  assert.equal(V(U({ firstAt: null, sinceAt: null, sinceTotal: null })).tokens.rows[0].label, '這位夥伴合計', '新後台但沒有第一天（null）也當舊的')
})

test('usageView 從沒按過但有第一天：條上數字是全部、不加字；明細第一行「自 11/20 起」＝全部，不放旗子、不放「全部（含起算前）」；跨年寫「自 2025/11/20 起」', () => {
  const v = V(U({ firstAt: at(2026, 11, 20, 3, 30), sinceAt: null, sinceTotal: null }))
  assert.equal(v.tokens.text, '168 萬'); assert.equal(v.tokens.note, undefined, '條上不加任何字')
  assert.deepEqual(v.tokens.rows.map(r => [r.key, r.label, r.value, !!r.flag, !!r.main]), [['since', '自 11/20 起', '168 萬', false, true], ['here', '本視窗', '41 萬', false, false], ['sub', '其中子代理', '9 萬', false, false], ['before', '之前的視窗', '127 萬', false, false]])
  assert.doesNotMatch(JSON.stringify(v.tokens.rows), /全部（含起算前）/, '起算前是 0，不再多寫一行同樣的數字')
  assert.equal(V(U({ firstAt: at(2025, 11, 20, 3, 30) })).tokens.rows[0].label, '自 2025/11/20 起')
})

test('usageView 按過：條上數字是起算後的量（沒有任何小字，日期只在明細）；明細第一行帶旗子「自 12/5 14:10 起」，接「全部（含起算前）」，再縮排「本視窗」「其中子代理」「之前的視窗」（那是全部的分法）', () => {
  const v = V(U({ firstAt: at(2026, 11, 20), sinceAt: at(2026, 12, 5, 14, 10), sinceTotal: 120_000 }))
  assert.equal(v.tokens.text, '12 萬'); assert.equal(v.tokens.note, undefined, '起算日期不放條上，只在明細第一行')
  assert.deepEqual(v.tokens.rows.map(r => [r.key, r.label, r.value, !!r.flag, !!r.sub]), [['since', '自 12/5 14:10 起', '12 萬', true, false], ['all', '全部（含起算前）', '168 萬', false, false], ['here', '本視窗', '41 萬', false, true], ['sub', '其中子代理', '9 萬', false, true], ['before', '之前的視窗', '127 萬', false, true]])
  assert.equal(V(U({ sinceAt: at(2026, 11, 28, 9), sinceTotal: 5 })).tokens.rows[0].label, '自 11/28 09:00 起', '今年更早的也寫到時分')
  assert.equal(V(U({ sinceAt: at(2025, 11, 28, 9), sinceTotal: 5 })).tokens.rows[0].label, '自 2025/11/28 起')
  assert.equal(V(U({ sinceAt: at(2026, 12, 5, 14, 10), sinceTotal: 0 })).tokens.text, '0', '剛起算＝從 0 起，不是空白')
  assert.equal(V(U({ sinceAt: at(2026, 12, 5, 14, 10), sinceTotal: 3_000_000 })).tokens.rows[1].value, '300 萬', '起算後的量不會比「全部」大（資料暫時不一致時取較大者）')
})

test('usageView 起算資料缺一半（只有時間或只有量）當沒按過；後台算得很大的數字照進位', () => {
  assert.equal(V(U({ sinceAt: at(2026, 12, 5, 14, 10), sinceTotal: null })).since.set, false); assert.equal(V(U({ sinceAt: null, sinceTotal: 5 })).since.set, false)
  assert.equal(V(U({ tokens: { total: 123_456_789_000, here: 1, before: 2, sub: 0, cacheRead: 0 } })).tokens.text, '1,235 億', '1,234.56 億 四捨五入取整數')
})

test('重新起算鈕的畫面資料：閒著／確認中（兩種說明，電腦與手機同一套字）／起算中／連不上；沒有用量資料的夥伴沒有鈕', () => {
  const first = V(U(), { since: { phase: 'confirming' } }).since.btn
  assert.deepEqual([first.state, first.label, first.confirming, first.disabled], ['confirming', '再按一次確認', true, false])
  assert.equal(first.ask, '累積會從現在重新開始算，原來的總量仍在「全部」裡；3 秒內沒按就取消')
  const again = V(U({ sinceAt: at(2026, 12, 5, 9, 0), sinceTotal: 5 }), { since: { phase: 'confirming' } }).since.btn
  assert.equal(again.ask, '目前的起算點（12/5 09:00）會被取代；3 秒內沒按就取消')
  const idle = V(U()).since.btn; assert.deepEqual([idle.state, idle.label, idle.disabled, idle.hint, idle.ask, idle.offlineText], ['idle', '重新起算', false, null, '', ''])
  const busy = V(U(), { since: { phase: 'busy' } }).since.btn; assert.deepEqual([busy.state, busy.disabled, busy.busy, busy.hint.text, busy.label], ['busy', true, true, '起算中…', '起算中…'], '起算中：鈕字改「起算中…」')
  const off = V(U(), { since: { offline: true } }).since.btn; assert.deepEqual([off.state, off.disabled, off.offline, off.offlineText, off.hint], ['offline', true, true, '現在連不上，連線後才能重新起算', { kind: 'ok', text: '現在連不上，連線後才能重新起算' }])
  assert.equal(V(U(), { since: { phase: 'confirming', offline: true } }).since.btn.state, 'confirming', '確認中優先；連不上是按下去之後才會有的')
  assert.equal(V(U(), { since: { failText: '重新起算沒有成功，請稍後再試' } }).since.failText, '重新起算沒有成功，請稍後再試')
  assert.equal(usageView(F(null, { contextPct: null }), { now: NOW }).since, null, '沒供任何用量資料就沒有這些')
  assert.ok(usageView(F(U(), { engine: 'codex' }), { now: NOW }).since, '其他廠牌供了累積 token 就有重新起算（#2760）')
})

test('就地確認的字：「3 秒」跟狀態機的等待時間同一個數字；「校準數字」改名後畫面上不再有「重新計算」', () => {
  assert.equal(SINCE_CONFIRM_MS, 3000)
  for (const s of [USAGE_SINCE_TEXT.confirmFirst, USAGE_SINCE_TEXT.confirmAgain('12/5 09:00')]) assert.match(s, new RegExp(`${SINCE_CONFIRM_MS / 1000} 秒內沒按就取消`))
  assert.doesNotMatch(JSON.stringify([USAGE_TEXT, USAGE_SINCE_TEXT, USAGE_SINCE_TEXT.done('1:00'), USAGE_SINCE_TEXT.confirmAgain('x')]), /重新計算/)
  assert.equal(USAGE_TEXT.recalc, '校準數字')
})

// ---- 狀態機（計時器注入，不等真的 3 秒）----
const fakeTimers = () => {
  const t = { list: [], set(fn, ms) { const h = { fn, ms, off: false }; t.list.push(h); return h }, clear(h) { h.off = true }, fire() { for (const h of t.list.splice(0)) if (!h.off) h.fn() } }
  return t
}
const mkFlow = (o = {}) => { const t = fakeTimers(), seen = []; const flow = createSinceFlow({ setTimer: t.set, clearTimer: t.clear, onChange: () => seen.push('c'), minGapMs: 0, ...o }); return { t, flow, seen } }   // 預設不擋連點（其他測試連按好幾下）；連點忽略有自己的測試

test('狀態機：第一次按→確認中並開始計時（不送出）；再按一次才送出；3 秒沒按就恢復閒著、再按又是第一次', async () => {
  const { t, flow } = mkFlow(); let sent = 0; const send = async () => { sent++; return { ok: true } }
  assert.equal(flow.stateFor('A'), 'idle')
  assert.equal(await flow.press('A', send), null); assert.equal(flow.stateFor('A'), 'confirming'); assert.equal(sent, 0, '第一次按不送'); assert.equal(t.list.length, 1); assert.equal(t.list[0].ms, SINCE_CONFIRM_MS)
  t.fire(); assert.equal(flow.stateFor('A'), 'idle', '3 秒沒再按就恢復'); assert.equal(sent, 0)
  assert.equal(await flow.press('A', send), null); assert.equal(sent, 0, '恢復後再按算第一次')
  assert.deepEqual(await flow.press('A', send), { ok: true }); assert.equal(sent, 1, '確認中再按一次才送出'); assert.equal(flow.stateFor('A'), 'idle'); assert.ok(t.list.every(h => h.off) || t.list.length === 0, '送出時確認的計時器已停')
})

test('狀態機：起算中再按不重送；送出時是起算中、結果回來恢復閒著；send 丟錯也不卡在起算中', async () => {
  const { flow } = mkFlow(); let release, sent = 0
  const send = () => new Promise(res => { sent++; release = () => res({ ok: true, sinceAt: 1 }) })
  await flow.press('A', send); const p = flow.press('A', send); assert.equal(flow.stateFor('A'), 'busy')
  assert.equal(await flow.press('A', send), null, '起算中再按不重送'); assert.equal(sent, 1)
  release(); assert.deepEqual(await p, { ok: true, sinceAt: 1 }); assert.equal(flow.stateFor('A'), 'idle')
  const quiet = console.warn; console.warn = () => {}
  try { await flow.press('B', async () => 1); const r = await flow.press('B', async () => { throw new Error('boom') }); assert.equal(r.ok, false); assert.equal(r.text, '重新起算沒有成功，請稍後再試'); assert.equal(flow.stateFor('B'), 'idle') } finally { console.warn = quiet }
})

test('狀態機：換夥伴就歸零——對上一位的確認不會帶給下一位；resetConfirm 與按別位都會清掉舊計時器；起算中不被換看別位打斷', async () => {
  const { t, flow } = mkFlow(); let sent = 0; const send = async () => { sent++; return { ok: true } }
  await flow.press('A', send); assert.equal(flow.stateFor('A'), 'confirming')
  flow.resetConfirm(); assert.equal(flow.stateFor('A'), 'idle'); assert.ok(t.list[0].off, '計時器清掉了'); assert.equal(await flow.press('A', send), null, '歸零後再按算第一次'); assert.equal(sent, 0)
  await flow.press('B', send); assert.equal(flow.stateFor('A'), 'idle', '按了別位，A 的確認歸零'); assert.equal(flow.stateFor('B'), 'confirming')
  assert.equal(await flow.press('A', send), null, 'A 不會因為 B 的確認就直接送出'); assert.equal(sent, 0)
  let release; const slow = () => new Promise(res => { release = () => res({ ok: true }) })
  await flow.press('C', slow); const p = flow.press('C', slow); assert.equal(flow.stateFor('C'), 'busy'); flow.resetConfirm(); assert.equal(flow.stateFor('C'), 'busy', '送出中的不被打斷'); release(); await p
})

test('狀態機：銷毀（dispose）清掉計時器，之後不再通知畫面、也不再受理按下', async () => {
  const { t, flow, seen } = mkFlow(); await flow.press('A', async () => ({ ok: true }))
  const n = seen.length; flow.dispose(); assert.ok(t.list[0].off, '銷毀時計時器清掉'); t.list[0].fn(); assert.equal(seen.length, n, '銷毀後不再通知')
  assert.equal(await flow.press('A', async () => ({ ok: true })), null); assert.equal(flow.stateFor('A'), 'idle')
  const { flow: f2 } = mkFlow(); let release; await f2.press('Z', () => new Promise(r => { release = () => r({ ok: true }) })); const p = f2.press('Z', () => new Promise(r => { release = () => r({ ok: true }) })); f2.dispose(); release(); assert.deepEqual(await p, { ok: true })
})

test('狀態機：連點兩下（確認後 400 毫秒內再按）忽略，仍在確認中、3 秒計時不重來；過了才算「再按一次」', async () => {
  let clock = 10_000; const { t, flow } = mkFlow({ minGapMs: SINCE_MIN_GAP_MS, now: () => clock }); let sent = 0; const send = async () => { sent++; return { ok: true } }
  assert.equal(SINCE_MIN_GAP_MS, 400); assert.ok(SINCE_MIN_GAP_MS < SINCE_CONFIRM_MS)
  assert.equal(await flow.press('A', send), null); assert.equal(flow.stateFor('A'), 'confirming')
  clock += 150; assert.equal(await flow.press('A', send), null, '雙擊的第二下當沒按'); assert.equal(sent, 0, '沒有衝過確認直接送出'); assert.equal(flow.stateFor('A'), 'confirming', '仍在確認中'); assert.equal(t.list.length, 1); assert.equal(t.list[0].off, false, '計時器沒被重來')
  clock += 249; assert.equal(await flow.press('A', send), null); assert.equal(sent, 0, '399 毫秒還算連點')
  clock += 1; assert.deepEqual(await flow.press('A', send), { ok: true }); assert.equal(sent, 1, '滿 400 毫秒的再按才算確認')
  clock += 10; await flow.press('B', send); clock += 10; await flow.press('B', send); assert.equal(sent, 1, '另一位夥伴也一樣要隔開'); clock += 500; await flow.press('B', send); assert.equal(sent, 2)
})

// ---- 送出與三種結果 ----
const friend = { node: 'M1', partnerId: 'p_' + 'a'.repeat(20) }
const quietRun = async (api, f = friend) => { const logs = []; const r = await runSince({ api, friend: f, now: () => NOW, log: (...a) => logs.push(a.join(' ')) }); return { r, logs } }

test('送出：body 只帶節點與夥伴代號；回 ok:true 算成功（用後台回的時間，沒回就用現在），文字「已從 14:10 重新起算」', async () => {
  const seen = []; const t = at(2026, 12, 5, 14, 10)
  const { r } = await quietRun({ partnerUsageSince: async b => { seen.push(b); return { ok: true, since_at: new Date(t).toISOString(), since_total: 0 } } })
  assert.deepEqual(seen, [{ node: 'M1', partner_id: friend.partnerId }]); assert.deepEqual(buildSinceBody(friend), seen[0])
  assert.equal(r.ok, true); assert.equal(r.sinceAt, t); assert.equal(r.text, `已從 ${clockText(t)} 重新起算`)
  const noAt = await quietRun({ partnerUsageSince: async () => ({ ok: true }) }); assert.equal(noAt.r.sinceAt, NOW); assert.equal(noAt.r.text, `已從 ${clockText(NOW)} 重新起算`)
})

test('結果：回 ok:false、舊後台 404、其他 HTTP 錯誤、格式被擋下、沒看過的錯誤＝失敗；尚未登入＝失敗並說「請先登入」；只有「連線失敗」才是連不上（正向比對）；原文進記錄、畫面只說白話', async () => {
  const FAIL = '重新起算沒有成功，請稍後再試', OFF = '現在連不上，連線後才能重新起算'
  const a = await quietRun({ partnerUsageSince: async () => ({ ok: false, error: 'no_usage' }) })
  assert.deepEqual([a.r.ok, a.r.kind, a.r.text], [false, 'fail', FAIL]); assert.match(a.logs.join('|'), /no_usage/)
  for (const raw of ['HTTP 404 not_found', 'HTTP 409 no_usage', 'HTTP 500 internal', 'HTTP 401 unauthorized', '夥伴代號格式不對', 'error sending request for url', 'timed out']) {
    const x = await quietRun({ partnerUsageSince: async () => { throw new Error(raw) } })
    assert.deepEqual([x.r.ok, x.r.kind, x.r.text], [false, 'fail', FAIL], `${raw}：不是「連線失敗」就是失敗，不能判成連不上而讓鈕變灰`); assert.ok(x.logs.join('|').includes(raw), '原文進記錄'); assert.doesNotMatch(x.r.text, /HTTP|404|not_found/)
  }
  const login = await quietRun({ partnerUsageSince: async () => { throw new Error('尚未登入，無法重新起算用量') } })
  assert.deepEqual([login.r.ok, login.r.kind, login.r.text], [false, 'fail', '請先登入，才能重新起算'], '沒登入重試也沒用：說要先登入，不說「請稍後再試」'); assert.ok(login.logs.join('|').includes('尚未登入'))
  for (const raw of ['連線失敗：dns error', 'partner_usage_since 連線失敗：error sending request', '連線失敗：讀回應中斷']) {
    const x = await quietRun({ partnerUsageSince: async () => { throw new Error(raw) } })
    assert.deepEqual([x.r.ok, x.r.kind, x.r.text], [false, 'offline', OFF], raw); assert.ok(x.logs.join('|').includes(raw))
  }
  const s = await quietRun({ partnerUsageSince: async () => { throw '連線失敗：字串' } }); assert.equal(s.r.kind, 'offline', 'Tauri 丟的可能是字串')
  assert.equal(sinceErrorKind('HTTP 404 not_found'), 'fail'); assert.equal(sinceErrorKind('x'), 'fail', '沒看過的錯誤當失敗'); assert.equal(sinceErrorKind(''), 'fail'); assert.equal(sinceErrorKind('partner_usage_since 連線失敗：x'), 'offline')
})

test('送出：舊的傳輸層沒有這個命令就說要先更新；夥伴沒有代號或節點就說還沒準備好；都記錄、不丟錯', async () => {
  const old = await quietRun({}); assert.deepEqual([old.r.ok, old.r.text], [false, '這個版本還不能重新起算，請先更新']); assert.ok(old.logs.length >= 1)
  const nop = await quietRun({ partnerUsageSince: async () => ({ ok: true }) }, { node: 'M1', partnerId: '' }); assert.deepEqual([nop.r.ok, nop.r.text], [false, '這位夥伴還沒準備好，暫時不能重新起算；稍後再試'], '說了怎麼辦')
  const nonode = await quietRun({ partnerUsageSince: async () => ({ ok: true }) }, { partnerId: friend.partnerId }); assert.equal(nonode.r.ok, false)
})

test('接線：transport 兩邊（電腦 invoke、手機 call）都有 partnerUsageSince，緊鄰 partnerArchive，指令名固定；單一出口地圖有登記', () => {
  const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const tauri = read('ui/lib/core/tauri.mjs')
  assert.match(tauri, /partnerArchive: body => invoke\('relay_partner_archive', \{ body \}\),[^\n]*\n  partnerUsageSince: body => invoke\('relay_partner_usage_since', \{ body \}\)/)
  assert.match(tauri, /partnerArchive: body => call\('android_partner_archive', \{ body \}\),\n  partnerUsageSince: body => call\('android_partner_usage_since', \{ body \}\)/)
  const map = read('../docs/唯一出口.md'); assert.match(map, /usage-since\.mjs/); assert.match(map, /usage-format\.mjs/)
})
