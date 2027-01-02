// #2708 用量列的資料整理：顏色門檻、token 寫法、資料太舊、重新計算狀態、沒有用量資料、roster 轉換、重新計算的跑法、手機開關、導覽。
// 每條都是「拿掉實作就紅」：把門檻、判斷、轉換改壞，對應的測試會變紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { USAGE_STALE_MS, USAGE_TEXT, ageText, calcFailText, compactRound, ctxTone, mergeLocalUsage, usageView } from '../../ui/lib/usage/usage-model.mjs'
import { formatTokenCount } from '../../ui/lib/usage/usage-format.mjs'
import { runRecalc } from '../../ui/lib/usage/usage-recalc.mjs'
import { USAGE_BAR_KEY, readUsageBar, writeUsageBar } from '../../ui/lib/usage/usage-pref.mjs'
import { usageOf, buildFriends } from '../../ui/lib/roster/roster.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'
import { CONTEXT_SHOW_PCT, CONTEXT_WARN_PCT, contextLabel } from '../../ui/lib/account/context-usage.mjs'
import { usageAccountFromShare, usageAccountOf } from '../../ui/lib/usage/usage-account.mjs'

const usage = (o = {}) => ({ has: true, account: null, ctxPct: null, compact: 2, compactLimit: 4, tokens: { total: 1_680_000, here: 410_000, before: 1_270_000, sub: 90_000, cacheRead: 37_770_000 }, ageSec: 60, device: '工作機', calc: 'idle', calcError: '', ...o })
const friend = (o = {}, u = usage()) => ({ id: 'M1/p1', engine: 'claude', contextPct: 62, usage: u, ...o })

test('內容用量顏色：69 綠、70 黃、79 黃、80 紅（80＝自動交接的門檻）；沒有數字＝沒有顏色', () => {
  assert.equal(ctxTone(0), 'ok'); assert.equal(ctxTone(69), 'ok'); assert.equal(ctxTone(70), 'mid')
  assert.equal(ctxTone(CONTEXT_WARN_PCT - 1), 'mid'); assert.equal(ctxTone(CONTEXT_WARN_PCT), 'high'); assert.equal(ctxTone(100), 'high')
  assert.equal(ctxTone(null), null); assert.equal(ctxTone(101), null); assert.equal(ctxTone(NaN), null)
  assert.equal(usageView(friend({ contextPct: 91 })).ctx.tone, 'high')
  assert.equal(usageView(friend({ contextPct: 91 })).ctx.text, '91%', '數字照寫，不能只靠顏色')
})

test('70％只定一次（#2773）：用量長條變黃的門檻就是名單小字出現的門檻，用量列不自己再定一個', () => {
  assert.equal(ctxTone(CONTEXT_SHOW_PCT - 1), 'ok'); assert.equal(ctxTone(CONTEXT_SHOW_PCT), 'mid')
  assert.equal(contextLabel({ contextPct: CONTEXT_SHOW_PCT - 1 }), null)
  assert.equal(contextLabel({ contextPct: CONTEXT_SHOW_PCT })?.text, `上下文 ${CONTEXT_SHOW_PCT}%`)
  const src = fs.readFileSync(new URL('../../ui/lib/usage/usage-model.mjs', import.meta.url), 'utf8')
  assert.equal(/CTX_WARN_PCT|_PCT\s*=\s*70\b|>=\s*70\b/.test(src), false)
})

test('累積 token 寫法：1,680,000＝「168 萬」、不足一萬照原數、上億用「億」、沒有數字＝空字串', () => {
  assert.equal(formatTokenCount(1_680_000), '168 萬')
  assert.equal(formatTokenCount(37_770_000), '3,777 萬')
  assert.equal(formatTokenCount(9_876), '9,876')
  assert.equal(formatTokenCount(0), '0')
  assert.match(formatTokenCount(250_000_000), /億$/)
  assert.equal(formatTokenCount(null), ''); assert.equal(formatTokenCount(-5), ''); assert.equal(formatTokenCount('x'), '')
})

test('琥珀色（hot）與自動交接同一個規則：用量 91% 時，輪數＝已壓縮次數＋1 ≥ N 就到了（已壓縮 N-1 次起）；邊界 N-2 不亮、N-1 亮、N 亮；提示講請交接；沒有數字就沒有這一項、不放 0（用量條件與沒讀數的路徑見 usage-compact-hot-2728.test.mjs）', () => {
  const at = (compact, N) => usageView(friend({ contextPct: 91 }, usage({ compact, compactLimit: N }))).compact
  for (const N of [2, 3, 4, 10]) {
    assert.equal(at(N - 2, N).hot, false, `N=${N}：已壓縮 N-2 次還沒到`)
    assert.equal(at(N - 1, N).hot, true, `N=${N}：已壓縮 N-1 次＝第 N 輪，用量再滿就交接，要亮（設定頁寫「壓縮過 N-1 次」）`)
    assert.equal(at(N, N).hot, true, `N=${N}：已壓縮 N 次當然亮`); assert.equal(at(N + 1, N).hot, true)
  }
  assert.equal(at(0, 2).hot, false, 'N=2 剛開始（沒壓縮過）不亮'); assert.equal(at(1, 2).hot, true, 'N=2 壓縮過 1 次就亮（設定頁的例子）')
  assert.equal(compactRound(0), 1); assert.equal(compactRound(2), 3)
  const hot = at(3, 4)
  assert.equal(hot.hot, true); assert.equal(hot.title, '已壓縮 3 次，請交接'); assert.equal(hot.text, '3', '條上只有數字，沒有「請交接」')
  assert.equal(at(2, 4).title, '已壓縮 2 次', '還沒到的提示只講次數')
  assert.equal(usageView(friend({ contextPct: 91 }, usage({ compact: 5, compactLimit: null }))).compact.hot, false, '沒設上限不換色（用量已 91% 也一樣）')
  const unk = usageView(friend({}, usage({ compact: null }))).compact
  assert.equal(unk.text, '—', '次數不明畫「—」，不放 0'); assert.equal(unk.hot, false); assert.equal(unk.n, null)
  assert.equal(usageView(friend({}, usage({ compact: undefined }))).compact.text, '—')
  assert.equal(usageView(friend({}, usage({ compact: 0 }))).compact.text, '0', '真的是 0 照寫 0')
})

test('資料太舊：超過暫定 30 分鐘只在累積圖示加小黃點、明細裡校準數字旁寫資料多舊；剛好 30 分鐘不算；條上沒有電腦名', () => {
  assert.equal(USAGE_STALE_MS, 30 * 60 * 1000)
  assert.equal(usageView(friend({}, usage({ ageSec: 1800 }))).stale, null, '剛好 30 分鐘不算舊')
  const v = usageView(friend({}, usage({ ageSec: 1801 })))
  assert.ok(v.stale); assert.equal(v.recalc.stale, true, '小黃點與校準數字旁的說明跟著 stale')
  assert.equal(v.stale.title, '資料是 30 分鐘前的（工作機），可在明細裡校準', '停住說的那句'); assert.deepEqual(v.recalc.notes, ['資料是 30 分鐘前的（工作機）'], '明細裡校準數字旁邊那一行（不含「可在明細裡校準」）'); assert.equal(v.recalc.disabled, false, '資料太舊不讓鈕變灰或變色')
  assert.equal(usageView(friend({}, usage({ ageSec: 3 * 3600 }))).stale.age, '3 小時前')
  assert.equal(usageView(friend({}, usage({ ageSec: null }))).stale, null, '沒給距今秒數不判舊')
  assert.equal(ageText(5 * 60_000), '5 分鐘前')
  assert.equal(usageView(friend({ status: 'offline' }, usage({ ageSec: 7200 }))).stale.age, '2 小時前', '離線夥伴照樣顯示最後一份、照樣依太舊規則變黃')
})

test('計算中：按鈕變灰且說明、token 數字不顯示；失敗：原處白話原因、原文不上畫面', () => {
  const run = usageView(friend(), { local: { running: true, error: '' } })
  assert.equal(run.calc, 'running'); assert.equal(run.tokens, null); assert.equal(run.recalc.disabled, true)
  assert.deepEqual(run.recalc.notes, [USAGE_TEXT.recalcBusy])
  assert.ok(run.ctx && run.compact, '其他兩項照常')
  const bk = usageView(friend({}, usage({ calc: 'failed', calcError: 'ENOENT: no such file C:\\x\\a.jsonl' })))
  assert.equal(bk.failText, '找不到這位夥伴的對話記錄'); assert.doesNotMatch(bk.failText, /ENOENT|jsonl/)
  assert.equal(calcFailText('socket hang up'), '校準數字沒有成功，請稍後再試')
  assert.equal(calcFailText('request timed out'), '算太久了，請稍後再試')
  assert.equal(usageView(friend(), { local: { running: false, error: '自己的原因' } }).failText, '自己的原因')
})

test('非本機的夥伴：校準數字鈕變灰並白話說明要到那台電腦；本機可按', () => {
  const r = usageView(friend(), { isLocal: false }).recalc
  assert.equal(r.disabled, true); assert.equal(r.blocked, true); assert.deepEqual(r.notes, ['要在這位夥伴所在的電腦上才能校準'])
  assert.equal(usageView(friend(), { isLocal: true }).recalc.disabled, false)
})

test('輪數規則與 Rust 自動交接一致（兩種語言沒辦法共用函式，讀 Rust 原始碼確認 round_of 仍是 count＋1、叫交接的條件仍是輪數 ≥ N 而且用量 ≥ 80；沒讀數只看次數；80 這個數字也相同）', () => {
  const rs = fs.readFileSync(new URL('../../src-tauri/src/bridge/compact.rs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(rs, /pub fn round_of\(count: u32\) -> u32 \{\n    count\.saturating_add\(1\)\n\}/, 'Rust 的輪數不是已壓縮次數＋1 了：usage-model.mjs 的 compactRound 與設定頁說明要一起改')
  const gauge = fs.readFileSync(new URL('../../src-tauri/src/bridge/compact/gauge.rs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(gauge, /Gauge::Pct\(p\) => round_of\(count\) >= n && p >= CONTEXT_CALL_PCT/, 'Rust 叫交接的條件變了：用量列的琥珀色規則（usage-model.mjs 的 isCompactHot）要一起改')
  assert.match(gauge, /Gauge::Missing => count >= n,/, 'Rust 沒讀數時的條件變了（已壓縮次數 ≥ N）：isCompactHot 沒讀數那一條要一起改')
  assert.match(gauge, /Gauge::Stale => false,/, 'Rust 的「讀數太舊先不叫」變了：畫面端對不上這一條，要重新評估 isCompactHot')
  const pct = rs.match(/pub const CONTEXT_CALL_PCT: u8 = (\d+);/)
  assert.ok(pct, 'Rust 的 CONTEXT_CALL_PCT 找不到了')
  assert.equal(CONTEXT_WARN_PCT, Number(pct[1]), `用量門檻不同：Rust 是 ${pct[1]}、畫面是 ${CONTEXT_WARN_PCT}，兩邊要一起改`)
})

test('按灰鈕要說的那一句（recalc.hint）：計算中＝ok「計算中…」、不在這台＝ok（一般提示色，不是出錯）「要在這位夥伴所在的電腦上才能校準」（太舊也只這一句）；能按就沒有', () => {
  assert.deepEqual(usageView(friend(), { local: { running: true, error: '' } }).recalc.hint, { kind: 'ok', text: '計算中…' })
  assert.deepEqual(usageView(friend(), { isLocal: false }).recalc.hint, { kind: 'ok', text: '要在這位夥伴所在的電腦上才能校準' })
  const old = usageView(friend({}, usage({ ageSec: 7200 })), { isLocal: false }).recalc
  assert.deepEqual(old.notes, ['資料是 2 小時前的', '要在這位夥伴所在的電腦上才能校準'].map((t, i) => (i === 0 ? t + '（工作機）' : t)), '太舊在上、不在這台的原因在下'); assert.equal(old.hint.text, USAGE_TEXT.recalcRemote, '旁邊可以帶太舊的說明，按一下的那句只講為什麼不能按')
  assert.equal(usageView(friend()).recalc.hint, null); assert.equal(usageView(friend({}, usage({ ageSec: 7200 }))).recalc.hint, null)
})

test('沒有用量資料（舊後台、任何廠牌都沒供資料）：只有帳號與「無用量資料」，不放空欄位、不放 0', () => {
  for (const f of [friend({ contextPct: null }, null), friend({ engine: 'codex', contextPct: null }, null), friend({ engine: 'gemini', contextPct: null }, null), friend({ contextPct: null }, { has: false })]) {
    const v = usageView(f, { account: { vendor: 'codex', email: 'x@example.test' } })
    assert.equal(v.mode, 'none'); assert.equal(v.none, '無用量資料'); assert.equal(v.ctx, null); assert.equal(v.compact, null); assert.equal(v.tokens, null)
    assert.equal(v.account.email, 'x@example.test')
  }
  assert.equal(usageView(friend({ contextPct: null }, null)).account.email, '帳號不明', '沒有用量資料那列的帳號格一定在，沒給帳號就寫帳號不明，不寫死信箱')
})

test('#6865 看不到帳號清單的平台：用量列不顯示帳號那一格、不寫「帳號不明」；電腦查不到照樣寫', () => {
  assert.equal(usageAccountOf(friend(), null, false), false, 'accountRoster 為否就不查、回 false')
  assert.equal(usageAccountFromShare(friend(), { 'M1/p1': { vendor: 'claude', email: '', unknown: true } }, false), false, '獨立視窗同樣不顯示')
  assert.equal(usageView(friend(), { account: false }).account, null, '有用量資料時帳號格不在、其他用量照舊')
  assert.ok(usageView(friend(), { account: false }).tokens)
  const none = usageView(friend({ contextPct: null }, null), { account: false })
  assert.equal(none.mode, 'none'); assert.equal(none.account, null, '沒有用量資料時也不補「帳號不明」')
  assert.equal(usageView(friend({ contextPct: null }, null)).account.email, '帳號不明', '看得到清單的平台查不到照樣寫')
  assert.equal(usageAccountOf(friend(), null).unknown, true, '預設照舊查、查不到是 unknown')
})

test('明細列：合計、本視窗、其中子代理、之前的視窗、不含重複讀取；缺的欄位不放', () => {
  const t = usageView(friend()).tokens
  assert.deepEqual(t.rows.map(r => [r.label, r.value]), [['這位夥伴合計', '168 萬'], ['本視窗', '41 萬'], ['其中子代理', '9 萬'], ['之前的視窗', '127 萬']])
  assert.equal(t.cache, '快取讀取 3,777 萬')
  assert.doesNotMatch(JSON.stringify(t), /\d+ ?倍/, '說明裡不寫死倍數')
  const only = usageView(friend({}, usage({ tokens: { total: 5000, here: null, before: null, sub: null, cacheRead: null } }))).tokens
  assert.deepEqual(only.rows.map(r => r.key), ['total']); assert.equal(only.cache, '')
})

const P1 = 'p_' + '1'.repeat(20), P2 = 'p_' + '2'.repeat(20), P3 = 'p_' + '3'.repeat(20)
test('roster：後台 a.usage 安全轉成 friend.usage；缺什麼就是 null；舊後台沒有＝null；離線也帶最後一份', () => {
  assert.equal(usageOf(undefined), null); assert.equal(usageOf('x'), null); assert.equal(usageOf({}), null); assert.equal(usageOf({ compact: 'a' }), null)
  const u = usageOf({ compact: 2, compact_limit: 3, tokens: { total: 100, here: 40, before: 60, sub: 7, cache_read: 900 }, age_s: 12, device: ' 工作機 ' }, 77)
  assert.deepEqual(u, { has: true, account: null, ctxPct: null, compact: 2, compactLimit: 3, tokens: { total: 100, here: 40, before: 60, sub: 7, cacheRead: 900 }, ageSec: 12, ageAt: 77, device: '工作機', calc: 'idle', calcError: '', firstAt: null, sinceAt: null, sinceTotal: null, customConfig: null, login: null })
  assert.equal(usageOf({ compact: 1, tokens: { total: 'x' } }).tokens, null)
  assert.equal(usageOf({ compact: -1 }), null, '負數當沒有')
  const members = [{ id: 'M1', name: '工作機', agents: [{ name: 'a', partner_id: P1, online: true, usage: { compact: 1 } }], offline_agents: [{ name: 'b', partner_id: P2, usage: { compact: 4, age_s: 9000 } }, { name: 'c', partner_id: P3 }] }]
  const fr = buildFriends(members, { selfNode: 'X', selfName: 'X' })
  const by = n => fr[['a', 'b', 'c'].indexOf(n)]
  assert.equal(by('a').usage.compact, 1)
  assert.equal(by('b').usage.compact, 4, '離線夥伴的最後一份沒被清掉')
  assert.equal(by('c').usage, null)
})

test('#1918 訂閱還是金鑰：名單的 login 帶進 usage.login，只認 plan、key；本機的比後台新，本機沒說就沿用後台', () => {
  const at = raw => usageOf({ here: 40, compact: 1, ...raw })
  for (const v of ['plan', 'key']) assert.equal(at({ login: v }).login, v)
  for (const odd of [undefined, null, 'PLAN', 'oauth', true, {}]) assert.equal(at({ login: odd }).login, null, String(odd))
  const merged = (synced, local) => mergeLocalUsage(at({ login: synced }), { total: 50, here: 50, before: 0, login: local }).login
  assert.deepEqual([merged('key', 'plan'), merged('key', undefined), merged(undefined, 'key'), merged(undefined, 'x')], ['plan', 'key', 'key', null])
})

test('roster：後台用量的 custom_config 帶進 usage.customConfig，只認布林；缺壓縮次數的列照樣有 token 用量（#2716）', () => {
  assert.equal(usageOf({ here: 40, before: 60, compact: 1, custom_config: true }).customConfig, true)
  assert.equal(usageOf({ here: 40, before: 60, compact: 1, custom_config: false }).customConfig, false)
  for (const odd of [undefined, null, 'true', 1, {}]) assert.equal(usageOf({ here: 40, compact: 1, custom_config: odd }).customConfig, null, String(odd))
  const noCompact = usageOf({ here: 40, before: 60, compact: null, custom_config: true })
  assert.equal(noCompact.compact, null); assert.equal(noCompact.tokens.total, 100); assert.equal(noCompact.customConfig, true)
  const members = [{ id: 'M2', name: '家裡', agents: [{ name: 'a', partner_id: P1, online: true, usage: { here: 1, compact: 0, custom_config: true } }] }]
  assert.equal(buildFriends(members, { selfNode: 'X', selfName: 'X' })[0].usage.customConfig, true, '遠端夥伴的旗標從名冊進來')
})

test('roster：後台定案形狀（全在 usage 頂層）— here/before/total/cache_read/sub 讀頂層，頂層優先於舊 tokens 子物件', () => {
  const u = usageOf({ here: 40, before: 60, total: 100, cache_read: 900, sub: 7, compact: 2, age_s: 12, device: '工作機' })
  assert.deepEqual(u.tokens, { total: 100, here: 40, before: 60, sub: 7, cacheRead: 900 })
  assert.equal(u.compact, 2); assert.equal(u.ageSec, 12); assert.equal(u.compactLimit, null, '後台不帶交接次數')
  assert.equal(usageOf({ here: 40, before: 60, compact: 0 }).tokens.total, 100, '沒給 total 就是 here+before')
  assert.deepEqual(usageOf({ here: 5, compact: 1, tokens: { total: 999, here: 1 } }).tokens, { total: 999, here: 5, before: null, sub: null, cacheRead: null }, '頂層的 here 蓋過舊子物件')
  assert.equal(usageOf({ here: 'x', compact: 1 }).tokens, null)
})

test('重新計算的跑法：沒接上命令或沒有代號就在原處講白話；失敗與丟錯都回白話並把原文寫進 log', async () => {
  const logs = []; const log = (...a) => logs.push(a.join(' '))
  assert.deepEqual(await runRecalc({ api: {}, partnerId: 'p1', log }), { ok: false, error: USAGE_TEXT.failNoApi })
  assert.deepEqual(await runRecalc({ api: { usageRecalc: async () => ({}) }, partnerId: '', log }), { ok: false, error: USAGE_TEXT.failNoPartner })
  assert.deepEqual(await runRecalc({ api: { usageRecalc: async id => ({ ok: id === 'p1' }) }, partnerId: 'p1', log }), { ok: true })
  const bad = await runRecalc({ api: { usageRecalc: async () => ({ ok: false, error: 'ENOENT secret/path' }) }, partnerId: 'p1', log })
  assert.equal(bad.error, '找不到這位夥伴的對話記錄')
  const thrown = await runRecalc({ api: { usageRecalc: async () => { throw new Error('boom raw') } }, partnerId: 'p1', log })
  assert.equal(thrown.ok, false); assert.doesNotMatch(thrown.error, /boom/)
  assert.ok(logs.some(l => l.includes('ENOENT secret/path')) && logs.some(l => l.includes('boom raw')), '原文進 log')
  assert.ok(logs.length >= 4, '每一種失敗都有記錄，不靜默')
})

test('手機開關：預設開、存取只走 local-prefs 的鍵、存不進去就寫 log 且這次照常', () => {
  assert.ok(LOCAL_KEYS.includes(USAGE_BAR_KEY))
  const mem = new Map(); const st = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) }
  assert.equal(readUsageBar(st), true, '沒記過＝開')
  assert.equal(writeUsageBar(false, st, () => {}), true); assert.equal(readUsageBar(st), false)
  assert.equal(writeUsageBar(true, st, () => {}), true); assert.equal(readUsageBar(st), true)
  const logs = []; const dead = { getItem: () => null, setItem: () => { throw new Error('quota') } }
  assert.equal(writeUsageBar(false, dead, m => logs.push(m)), false); assert.equal(logs.length, 1, '存不進去有 log')
  assert.equal(readUsageBar(dead), true)
  const broken = { getItem: () => { throw new Error('x') } }
  assert.equal(readUsageBar(broken), true, '讀不到＝開，不丟錯')
})

test('本機用量蓋過後台：數字、距今秒數、kept_old 用本機的；壓縮次數與裝置名留後台的；本機 null 就原樣；不改傳入物件', async () => {
  const synced = usageOf({ compact: 2, here: 1, before: 2, age_s: 9999, device: '工作機' })
  const frozen = JSON.stringify(synced)
  const m = mergeLocalUsage(synced, { total: 500, here: 200, before: 300, sub: 10, cache_read: 7, age_s: 3, kept_old: true })
  assert.deepEqual(m.tokens, { total: 500, here: 200, before: 300, sub: null, cacheRead: 7 }, 'before 取本機與後台較大者（本機 300 > 後台 2）；合計＝here＋before；後台沒給 sub 就沒有')
  assert.equal(m.ageSec, 3); assert.equal(m.keptOld, true); assert.equal(m.compact, 2); assert.equal(m.device, '工作機')
  assert.equal(JSON.stringify(synced), frozen)
  assert.equal(mergeLocalUsage(synced, null), synced)
  assert.equal(mergeLocalUsage(null, null), null)
  const only = mergeLocalUsage(null, { total: 9, here: 9, before: 0, sub: 0, cache_read: 0, age_s: 1, kept_old: false })
  assert.equal(only.has, true); assert.equal(only.tokens.total, 9); assert.equal(only.keptOld, false)
})

test('夥伴換過電腦：本機只看得到本機視窗，before 取本機與後台較大者、合計＝本視窗＋之前的視窗、本機 null 不覆蓋', async () => {
  const synced = usageOf({ compact: 1, here: 400_000, before: 3_000_000, total: 3_400_000, age_s: 9000, device: 'A 機' })
  const m = mergeLocalUsage(synced, { total: 400_000, here: 400_000, before: 0, sub: 5, cache_read: 9, age_s: 2, kept_old: true })
  assert.equal(m.tokens.total, 3_400_000, '合計不能被本機縮小')
  assert.equal(m.tokens.before, 3_000_000, 'before 取較大者，不被本機的 0 蓋掉')
  assert.equal(m.tokens.here, 400_000); assert.equal(m.ageSec, 2); assert.equal(m.keptOld, true)
  assert.equal(usageView(friend({}, m)).tokens.text, '340 萬')
  assert.equal(mergeLocalUsage(synced, { total: 3_900_000, here: 900_000, before: 3_000_000, sub: 0, cache_read: 0, age_s: 1, kept_old: false }).tokens.total, 3_900_000, '本機較大用本機')
  const noBefore = usageOf({ compact: 1, here: 400_000, total: 400_000 })
  assert.equal(mergeLocalUsage(noBefore, { total: 500, here: 200, before: 300, sub: 0, cache_read: 0, age_s: 1, kept_old: false }).tokens.before, 300, '後台沒有 before 才用本機的')
  assert.equal(mergeLocalUsage(synced, null), synced)
  assert.equal(mergeLocalUsage(synced, { here: 5 }), synced, '沒有合計的本機結果不算資料')
  const odd = mergeLocalUsage(usageOf({ compact: 1, here: 100, before: 5000, total: 5100 }), { total: 200, here: 200, before: 0, sub: 0, cache_read: 0, age_s: 1, kept_old: false })
  assert.equal(odd.tokens.before, 5000, '後台 before 比本機大用後台的'); assert.equal(odd.tokens.total, 5200, '合計＝here＋before，不是 max(本機合計, 後台合計)')
})

test('本機旗標還沒掃到（null／沒帶）時沿用後台的旗標；本機明確給 true／false 才以本機為準（#2716）', async () => {
  const { usageAccountOf } = await import('../../ui/lib/usage/usage-account.mjs')
  const roster = { accounts: [{ vendor: 'claude', account: 'x@example.test', plan: 'max', nodes: [{ node: 'M1', current: true }], windows: [] }] }
  const UNKNOWN = { vendor: 'claude', email: '', unknown: true }
  const MAIL = { vendor: 'claude', email: 'x@example.test' }
  const local = extra => ({ total: 9, here: 9, before: 0, sub: 0, cache_read: 0, age_s: 1, kept_old: false, ...extra })
  const pane = (backFlag, extra) => ({ node: 'M1', engine: 'claude', usage: mergeLocalUsage(usageOf({ here: 1, before: 2, compact: 1, custom_config: backFlag }), local(extra)) })
  assert.deepEqual(usageAccountOf(pane(true, { custom_config: null }), roster), UNKNOWN, '後台 true、本機剛重開還是 null：仍是帳號不明，不先閃成信箱')
  assert.deepEqual(usageAccountOf(pane(true, {}), roster), UNKNOWN, '後台 true、本機沒帶：仍是帳號不明')
  assert.deepEqual(usageAccountOf(pane(true, { custom_config: false }), roster), MAIL, '本機明確 false：照名冊顯示')
  assert.deepEqual(usageAccountOf(pane(false, { custom_config: true }), roster), UNKNOWN, '本機明確 true：帳號不明')
  assert.deepEqual(usageAccountOf(pane(undefined, { custom_config: null }), roster), MAIL, '兩邊都不知道：照名冊顯示')
  assert.equal(pane(false, { custom_config: 'true' }).usage.customConfig, false, '本機不是布林＝沒帶，沿用後台')
})
