// #2708 用量列的畫面：電腦與手機共用的 UsageBar／UsageSheet、接進 ChatPane（取代「上次接收訊息」、正在發生的事照舊優先）、手機開關、樣式與守門。
// 真的掛載（happy-dom 不排版：尺寸與顏色用樣式原文檢查，真畫面用 test/smoke 或預覽頁截圖）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { UsageBar, UsageSheet } from '../../ui/lib/usage/usage-bar.mjs'
import { usageView } from '../../ui/lib/usage/usage-model.mjs'
import { AsnLookPanel } from '../../ui/parts/look-panel.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const MAIL = 'x@example.test'
const U = (o = {}) => ({ has: true, account: null, ctxPct: null, compact: 2, compactLimit: 3, tokens: { total: 1_680_000, here: 410_000, before: 1_270_000, sub: 90_000, cacheRead: 37_770_000 }, ageSec: 60, device: '工作機', calc: 'idle', calcError: '', ...o })
const F = (o = {}, u = U()) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: 'a', engine: 'claude', status: 'idle', contextPct: 62, partnerId: 'p_' + 'a'.repeat(20), usage: u, ...o })
const view = (f = F(), o = {}) => usageView(f, { account: { vendor: 'claude', email: MAIL }, ...o })
const barText = m => { const c = m.find('.usage-bar').cloneNode(true); c.querySelectorAll('.usage-pop,.usage-bubble,.usage-tip').forEach(e => e.remove()); return c.textContent.replace(/\s+/g, ' ').trim() }

test('電腦：條上只有圖示和數字、帳號信箱；沒有「內容」「壓縮」「累積」字樣、電腦名、N 分鐘前', () => {
  const m = mountComponent(UsageBar, { view: view(F({}, U({ ageSec: 7200 }))), phone: false })
  try {
    const t = barText(m)
    assert.ok(t.includes(MAIL) && t.includes('62%') && t.includes('168 萬'), t)
    assert.doesNotMatch(t, /內容|壓縮|累積|工作機|分鐘前|小時前|請交接/)
    assert.equal(m.findAll('svg.usage-ic').length >= 4, true, '圖示用內嵌 SVG')
    assert.ok(m.find('.usage-acct .usage-ic-claude'), 'Claude 用星芒圖示')
    assert.equal(m.find('.usage-meter i').getAttribute('class'), 'tone-ok')
    assert.equal(m.find('.usage-meter i').style.width, '62%')
  } finally { m.unmount() }
})

test('電腦：非 Claude 的帳號用通用圖示；沒給帳號就沒有帳號那一塊', () => {
  const a = mountComponent(UsageBar, { view: usageView(F(), { account: { vendor: 'codex', email: MAIL } }) })
  const b = mountComponent(UsageBar, { view: usageView(F()) })
  try { assert.ok(a.find('.usage-acct .usage-ic-vendor')); assert.equal(a.find('.usage-ic-claude'), null); assert.equal(b.find('.usage-acct'), null) } finally { a.unmount(); b.unmount() }
})

test('長條顏色跟著百分比：黃、紅各一例；壓縮到上限的數字帶琥珀色標記，且條上沒有「請交接」', () => {
  const y = mountComponent(UsageBar, { view: view(F({ contextPct: 75 })) })
  const r = mountComponent(UsageBar, { view: view(F({ contextPct: 91 }, U({ compact: 3, compactLimit: 3 }))) })
  try {
    assert.equal(y.find('.usage-meter i').className, 'tone-mid')
    assert.equal(r.find('.usage-meter i').className, 'tone-high')
    assert.ok(r.find('.usage-compact.is-hot')); assert.equal(y.find('.usage-compact.is-hot'), null)
    assert.equal(r.find('.usage-compact .usage-tip').textContent, '已壓縮 3 次，請交接'); assert.doesNotMatch(barText(r), /請交接/)
  } finally { y.unmount(); r.unmount() }
})

test('沒有用量資料：電腦＝帳號＋「無用量資料」，手機＝只有「無用量資料」；沒有長條、數字、重新計算鈕', () => {
  const v = view(F({ engine: 'codex' }))
  const d = mountComponent(UsageBar, { view: v, phone: false })
  const p = mountComponent(UsageBar, { view: v, phone: true })
  try {
    assert.equal(barText(d), `${MAIL}無用量資料`); assert.equal(barText(p), '無用量資料')
    for (const m of [d, p]) { assert.equal(m.find('.usage-meter'), null); assert.equal(m.find('.usage-recalc'), null); assert.doesNotMatch(barText(m), /\b0\b/) }
  } finally { d.unmount(); p.unmount() }
})

test('資料太舊：只有重新計算鈕變黃加小黃點，停住（title）才說「資料是 N 小時前的（電腦名）」；新資料沒有黃點', () => {
  const old = mountComponent(UsageBar, { view: view(F({}, U({ ageSec: 3 * 3600 }))) })
  const fresh = mountComponent(UsageBar, { view: view() })
  try {
    assert.ok(old.find('.usage-recalc.is-stale .usage-dot'))
    assert.match(old.find('.usage-recalc .usage-tip').textContent, /資料是 3 小時前的（工作機）/)
    assert.equal(fresh.find('.usage-dot'), null); assert.equal(fresh.find('.usage-recalc.is-stale'), null)
    assert.equal(old.findAll('.is-stale').length, 1, '只有按鈕變黃')
  } finally { old.unmount(); fresh.unmount() }
})

test('計算中：按鈕轉圈變灰（aria-disabled 並說明）、token 數字不顯示改放佔位；點下去不再發重新計算', async () => {
  const m = mountComponent(UsageBar, { view: view(F(), { local: { running: true, error: '' } }) })
  try {
    const b = m.find('.usage-recalc')
    assert.ok(b.className.includes('is-busy')); assert.equal(b.getAttribute('aria-disabled'), 'true'); assert.match(m.find('.usage-recalc .usage-tip').textContent, /正在重新計算/)
    assert.equal(m.find('.usage-tokens b'), null); assert.ok(m.find('.usage-tokens .is-pending'))
    await m.trigger(b, 'click'); assert.equal((m.emitted('recalc') ?? []).length, 0)
    assert.match(m.find('.usage-bubble').textContent, /正在重新計算/, '按了變灰的鈕，就地說明，不靜默')
  } finally { m.unmount() }
})

test('失敗：原處白話原因取代數字（外層狀態列會通知）', () => {
  const m = mountComponent(UsageBar, { view: view(F({}, U({ calc: 'failed', calcError: 'ENOENT x' }))) })
  try { assert.equal(m.find('.usage-bad').textContent, '找不到這位夥伴的對話記錄'); assert.equal(m.find('.usage-tokens b'), null) } finally { m.unmount() }
})

test('非本機夥伴：重新計算鈕變灰，點了就地說明「要到那台電腦重新計算」，不發事件', async () => {
  const m = mountComponent(UsageBar, { view: view(F(), { isLocal: false }) })
  try {
    const b = m.find('.usage-recalc'); assert.ok(b.className.includes('is-blocked')); assert.equal(b.getAttribute('aria-disabled'), 'true')
    await m.trigger(b, 'click'); assert.equal((m.emitted('recalc') ?? []).length, 0)
    assert.match(m.find('.usage-bubble').textContent, /別台電腦，要到那台電腦重新計算/)
  } finally { m.unmount() }
})

test('電腦：按重新計算發 recalc；停住在累積那格才有明細浮層（含其中子代理）；條上按其他地方什麼都不發', async () => {
  const m = mountComponent(UsageBar, { view: view(), phone: false })
  try {
    await m.trigger(m.find('.usage-recalc'), 'click'); assert.equal(m.emitted('recalc').length, 1)
    await m.trigger(m.find('.usage-ctx'), 'click'); assert.equal((m.emitted('open') ?? []).length, 0, '電腦版按條上沒有抽屜')
    const pop = m.find('.usage-pop'); assert.ok(pop)
    assert.deepEqual(m.findAll('.usage-pop .usage-row').map(r => r.querySelector('span').textContent), ['這位夥伴合計', '本視窗', '之前的視窗', '其中子代理'])
    assert.match(pop.textContent, /不含重複讀取的 3,777 萬/)
  } finally { m.unmount() }
})

test('手機：按條上任一處發 open（不放帳號、沒有浮層）；按重新計算只發 recalc、不發 open', async () => {
  const m = mountComponent(UsageBar, { view: view(), phone: true })
  try {
    assert.equal(m.find('.usage-acct'), null); assert.equal(m.find('.usage-pop'), null); assert.equal(m.find('.usage-bar').getAttribute('role'), 'button')
    for (const sel of ['.usage-ctx', '.usage-compact', '.usage-tokens', '.usage-bar']) await m.trigger(m.find(sel), 'click')
    assert.equal(m.emitted('open').length, 4)
    await m.trigger(m.find('.usage-recalc'), 'click')
    assert.equal(m.emitted('open').length, 4, '按重新計算不會同時升起抽屜'); assert.equal(m.emitted('recalc').length, 1)
    assert.doesNotMatch(barText(m), new RegExp(MAIL))
  } finally { m.unmount() }
})

test('手機抽屜：最上面帳號信箱，接著累積 token 明細，最底全寬「重新計算」；按下發 recalc；變灰時說明', async () => {
  const m = mountComponent(UsageSheet, { view: view() })
  try {
    const kids = [...m.find('.usage-sheet').children].map(e => e.className.split(' ')[0])
    assert.equal(kids[0], 'usage-sheet-acct'); assert.equal(kids[kids.length - 1], 'usage-sheet-recalc')
    assert.ok(m.find('.usage-sheet-acct').textContent.includes(MAIL))
    assert.deepEqual(m.findAll('.usage-sheet .usage-row b').map(b => b.textContent), ['168 萬', '41 萬', '127 萬', '90,000'])
    assert.match(m.find('.usage-sheet-small').textContent, /不含重複讀取的 3,777 萬/)
    await m.trigger(m.find('.usage-sheet-recalc'), 'click'); assert.equal(m.emitted('recalc').length, 1)
  } finally { m.unmount() }
  const b = mountComponent(UsageSheet, { view: view(F(), { isLocal: false }) })
  try { await b.trigger(b.find('.usage-sheet-recalc'), 'click'); assert.equal((b.emitted('recalc') ?? []).length, 0); assert.match(b.find('.usage-sheet').textContent, /要到那台電腦重新計算/) } finally { b.unmount() }
})

test('手機抽屜：沒有用量資料時只有帳號與「無用量資料」，沒有按鈕', () => {
  const m = mountComponent(UsageSheet, { view: view(F({ engine: 'gemini' })) })
  try { assert.equal(m.find('.usage-sheet-recalc'), null); assert.match(m.find('.usage-sheet').textContent, /無用量資料/) } finally { m.unmount() }
})

// ---- 接進 ChatPane ----
const lines = m => m.findAll('.typing')
const mountPane = async propsFn => { const m = mountComponent(ChatPane, propsFn); await settle(m); return m }

test('ChatPane：閒著時最下面那一條是用量列，「上次接收訊息是…」不再出現；沒有用量資料走「無用量資料」', async () => {
  const m = await mountPane(V => V.reactive({ friend: F({ lastAt: Date.now() }), log: [], noBar: true }))
  try {
    assert.equal(lines(m).length, 1); assert.ok(m.find('.typing.usage-strip .usage-bar'))
    assert.doesNotMatch(m.find('.typing').textContent, /上次接收訊息/)
  } finally { m.unmount() }
  const n = await mountPane(V => V.reactive({ friend: F({ usage: null, lastAt: Date.now() }), log: [], noBar: true }))
  try { assert.match(n.find('.typing').textContent, /無用量資料/); assert.doesNotMatch(n.find('.typing').textContent, /上次接收訊息/) } finally { n.unmount() }
})

test('ChatPane：正在發生的事照舊優先佔用這一條，結束後回到用量列', async () => {
  let props
  const m = await mountPane(V => (props = V.reactive({ friend: F(), log: [], noBar: true, opNote: null })))
  try {
    assert.ok(m.find('.usage-bar'))
    props.opNote = { phase: 'working', done: false, text: '小文：處理中…' }; await settle(m)
    assert.equal(m.find('.usage-bar'), null); assert.equal(m.find('.typing').textContent.trim(), '小文：處理中…')
    props.opNote = null; await settle(m)
    assert.ok(m.find('.typing.usage-strip .usage-bar'), '結束回到用量列')
  } finally { m.unmount() }
})

test('ChatPane：群組沒有用量列；手機關掉開關閒著時整條不顯示，但正在發生的事照樣顯示', async () => {
  const room = await mountPane(V => V.reactive({ friend: F({ room: true }), log: [], noBar: true }))
  try { assert.equal(room.find('.usage-bar'), null) } finally { room.unmount() }
  let props
  const m = await mountPane(V => (props = V.reactive({ friend: F(), log: [], noBar: true, phone: true, usageBar: false, opNote: null })))
  try {
    assert.equal(m.find('.usage-bar'), null); assert.ok(m.find('.typing.usage-strip-off'), '底部沒有那一條')
    props.opNote = { phase: 'working', done: false, text: '小文：處理中…' }; await settle(m)
    assert.equal(m.find('.typing.usage-strip-off'), null); assert.match(m.find('.typing').textContent, /處理中/)
    props.opNote = null; props.usageBar = true; await settle(m)
    assert.ok(m.find('.usage-bar'), '打開開關回來')
  } finally { m.unmount() }
})

test('ChatPane：按重新計算走 usageApi.usageRecalc(夥伴代號)，算的時候變灰；沒接命令就在原處說明、不靜默', async () => {
  const calls = []; let release
  const api = { usageRecalc: id => new Promise(res => { calls.push(id); release = () => res({ ok: true }) }) }
  const f = F({ node: 'M1' })
  const m = await mountPane(V => V.reactive({ friend: f, log: [], noBar: true, selfNode: 'M1', usageApi: api }))
  try {
    await m.trigger(m.find('.usage-recalc'), 'click'); await settle(m)
    assert.deepEqual(calls, [f.partnerId])
    assert.ok(m.find('.usage-recalc.is-busy'), '計算中按鈕轉圈變灰'); assert.equal(m.find('.usage-tokens b'), null)
    release(); await settle(m)
    assert.equal(m.find('.usage-recalc.is-busy'), null); assert.ok(m.find('.usage-tokens b'))
  } finally { m.unmount() }
  const quiet = console.info; console.info = () => {}
  const n = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, selfNode: 'M1' }))
  try { await n.trigger(n.find('.usage-recalc'), 'click'); await settle(n); assert.equal(n.find('.usage-bad').textContent, '目前還不能重新計算') } finally { n.unmount(); console.info = quiet }
})

test('ChatPane：帳號從 usageAccount 取，沒給就不顯示、不寫死', async () => {
  const a = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, usageAccount: () => ({ vendor: 'claude', email: MAIL }) }))
  const b = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true }))
  try { assert.ok(a.find('.usage-mail').textContent === MAIL); assert.equal(b.find('.usage-acct'), null) } finally { a.unmount(); b.unmount() }
})

// ---- 手機開關（設定→外觀）----
test('外觀頁：只有手機給 usageBar 才有「對話底部顯示用量列」開關，勾選跟著值，改了發事件；電腦沒有', async () => {
  const none = mountComponent(AsnLookPanel, { items: [{ key: 'skin' }], skin: 'aero', layout: 'split' })
  const on = mountComponent(AsnLookPanel, { items: [{ key: 'skin' }], skin: 'aero', layout: 'stack', usageBar: true })
  const off = mountComponent(AsnLookPanel, { items: [{ key: 'skin' }], skin: 'aero', layout: 'stack', usageBar: false })
  try {
    assert.equal(none.find('.asn-look-usage'), null)
    assert.match(on.find('.asn-look-usage').textContent, /對話底部顯示用量列/)
    assert.equal(on.find('.asn-look-usage input').checked, true); assert.equal(off.find('.asn-look-usage input').checked, false)
    await off.trigger(off.find('.asn-look-usage input'), 'change', { checked: true })
    assert.deepEqual(off.emitted('usage-bar'), [[true]])
  } finally { none.unmount(); on.unmount(); off.unmount() }
})

// ---- 守門：樣式與手機頁 ----
const MOBILE = read('ui/themes/base/mobile.css'), LINE = read('ui/themes/line/line.css'), MODERN = read('ui/themes/modern/modern.css')
const usageRules = css => css.split('\n').filter(l => /\.usage-|is-usage/.test(l)).join('\n')

test('樣式：三種外觀都有；用量列的規則不寫死色碼；手機觸控目標 44；重新計算鈕與列高', () => {
  const base = styleCss()
  assert.doesNotMatch(usageRules(base) + usageRules(MOBILE) + usageRules(LINE) + usageRules(MODERN), /#[0-9a-fA-F]{3,8}\b/, '顏色一律用主題變數')
  assert.match(base, /\.usage-meter i\.tone-ok\{background:var\(--kit-ok\)\}/); assert.match(base, /tone-mid\{background:var\(--kit-warn\)\}/); assert.match(base, /tone-high\{background:var\(--kit-fail\)\}/)
  assert.match(LINE, /data-skin="line"\] \.usage-meter i\.tone-ok/); assert.match(MODERN, /data-skin="modern"\] \.usage-meter i\.tone-ok/)
  assert.match(MOBILE, /\.m-body \.usage-recalc\{width:44px;height:44px/); assert.match(MOBILE, /\.m-body \.usage-bar\{min-height:44px/)
  assert.match(base, /\.usage-recalc\.is-stale\{background:var\(--warn-bg\)/)
  assert.match(base, /\.usage-dot\{/)
  assert.match(base, /^\.usage-strip-off\{display:none\}/m)
})

test('手機頁：對話傳 usageBar 與 @usage-open、有用量抽屜、「⋯」選單的「用量」只在關掉時出現、設定→外觀有開關', () => {
  const html = read('ui/pages/m/m.html')
  assert.match(html, /:usage-bar="usageBar" :usage-account="usageAccount" @usage-open="openUsage"/)
  assert.match(html, /nav\.sheet === 'usage' && usageSheetView/)
  assert.match(html, /v-if="usageMenuShown"[^>]*@click="pickUsage"/)
  assert.match(html, /<asn-look-panel [^>]*:usage-bar="usageBar"[^>]*@usage-bar="setUsageBar"/)
  const sheet = html.indexOf("nav.sheet === 'usage'"); assert.ok(sheet > html.indexOf("nav.sheet === 'ops'"))
})

test('舊的「上次接收訊息」在最下面那一條拿掉了（用量列取代）', () => {
  assert.doesNotMatch(read('ui/lib/chat/chatpane/template.mjs'), /上次接收訊息是/)
})

test('手機失敗狀態：長條與百分比不跟失敗文字擠在同一行（has-fail 讓原因另起一行，百分比欄有固定寬）', () => {
  const m = mountComponent(UsageBar, { view: view(F({}, U({ calc: 'failed', calcError: 'ENOENT x' }))), phone: true })
  const ok = mountComponent(UsageBar, { view: view(F()), phone: true })
  try {
    assert.ok(m.find('.usage-bar').getAttribute('class').includes('has-fail')); assert.ok(m.find('.usage-ctx b').textContent.includes('62%'))
    assert.ok(!ok.find('.usage-bar').getAttribute('class').includes('has-fail'))
    const css = MOBILE.replace(/\s+/g, ' ')
    assert.match(css, /\.m-body \.usage-bar\.has-fail\{flex-wrap:wrap/); assert.match(css, /\.usage-bar\.has-fail \.usage-bad-phone\{[^}]*flex:1 0 100%/); assert.match(css, /\.m-body \.usage-ctx b\{flex:none;min-width:3ch/)
  } finally { m.unmount(); ok.unmount() }
})

test('沿用舊數字（kept_old）：電腦浮層與手機抽屜都多一行白話小字；沒標就沒有', () => {
  const KEPT = '部分舊對話記錄已不在這台電腦，沿用先前算好的數字'
  const v = view(F({}, U({ keptOld: true })))
  const d = mountComponent(UsageBar, { view: v }), s = mountComponent(UsageSheet, { view: v }), n = mountComponent(UsageBar, { view: view() })
  try {
    assert.equal(d.find('.usage-pop .usage-kept-old').textContent, KEPT); assert.equal(s.find('.usage-kept-old').textContent, KEPT)
    assert.equal(n.find('.usage-kept-old'), null); assert.doesNotMatch(barText(d), /沿用/)
  } finally { d.unmount(); s.unmount(); n.unmount() }
})

test('自動交接次數：後台不帶就用本機設定值補；本機也沒有就不亮琥珀', () => {
  const noLimit = U({ compact: 3, compactLimit: null })
  assert.equal(usageView(F({}, noLimit), { compactLimit: 3 }).compact.hot, true)
  assert.equal(usageView(F({}, noLimit), { compactLimit: 5 }).compact.hot, false)
  assert.equal(usageView(F({}, noLimit)).compact.hot, false)
  assert.equal(usageView(F({}, U({ compact: 3, compactLimit: 4 })), { compactLimit: 2 }).compact.hot, false, '後台有帶的以後台為準')
})

test('ChatPane：本機夥伴用 usage_get 的數字蓋過同步來的；重新計算回的新數字立刻換上；沿用舊數字多一行小字', async () => {
  const gets = []
  const api = { usageGet: async id => { gets.push(id); return { total: 2_000_000, here: 700_000, before: 1_300_000, sub: 0, cache_read: 0, age_s: 5, kept_old: true } }, usageRecalc: async () => ({ total: 2_500_000, here: 900_000, before: 1_600_000, sub: 0, cache_read: 0, age_s: 0, kept_old: false }) }
  const f = F({ node: 'M1' })
  const m = await mountPane(V => V.reactive({ friend: f, log: [], noBar: true, selfNode: 'M1', usageApi: api }))
  try {
    await settle(m)
    assert.deepEqual(gets, [f.partnerId]); assert.match(m.find('.usage-tokens b').textContent, /200 萬/, "本機比後台大：用本機的合計")
    assert.match(m.find('.usage-pop .usage-kept-old').textContent, /沿用先前算好的數字/)
    await m.trigger(m.find('.usage-recalc'), 'click'); await settle(m)
    assert.match(m.find('.usage-tokens b').textContent, /250 萬/); assert.equal(m.find('.usage-kept-old'), null)
  } finally { m.unmount() }
})

test('ChatPane：非本機夥伴不讀本機命令、用後台那份；重新計算鈕灰掉並說明在別台電腦', async () => {
  let called = 0
  const api = { usageGet: async () => { called++; return { total: 1, here: 1, before: 0, sub: 0, cache_read: 0, age_s: 0, kept_old: false } }, usageRecalc: async () => { called++ } }
  const m = await mountPane(V => V.reactive({ friend: F({ node: 'M2' }), log: [], noBar: true, selfNode: 'M1', usageApi: api }))
  try {
    await settle(m)
    assert.equal(called, 0); assert.match(m.find('.usage-tokens b').textContent, /168 萬/)
    assert.equal(m.find('.usage-recalc').getAttribute('aria-disabled'), 'true')
    assert.match(m.find('.usage-recalc .usage-tip').textContent, /這位夥伴在別台電腦，要到那台電腦重新計算/)
    await m.trigger(m.find('.usage-recalc'), 'click'); await settle(m); assert.equal(called, 0)
  } finally { m.unmount() }
})

test('ChatPane：自動交接次數從本機設定（compactLimit）補，只對本機夥伴；沒給就不亮琥珀', async () => {
  const hot = u => mountPane(V => V.reactive({ friend: F({ node: 'M1' }, U({ compact: 3, compactLimit: null })), log: [], noBar: true, selfNode: 'M1', ...u }))
  const a = await hot({ compactLimit: 3 }), b = await hot({}), c = await mountPane(V => V.reactive({ friend: F({ node: 'M2' }, U({ compact: 3, compactLimit: null })), log: [], noBar: true, selfNode: 'M1', compactLimit: 3 }))
  try { assert.ok(a.find('.usage-compact.is-hot')); assert.equal(b.find('.usage-compact.is-hot'), null); assert.equal(c.find('.usage-compact.is-hot'), null, '別台電腦的設定不是這台的') } finally { a.unmount(); b.unmount(); c.unmount() }
})

test('runRecalc：Tauri 丟的是字串也轉成白話並記原文；回新數字就帶 usage', async () => {
  const { runRecalc } = await import('../../ui/lib/usage/usage-recalc.mjs')
  const logs = []
  const bad = await runRecalc({ api: { usageRecalc: async () => { throw '找不到對話檔 secret' } }, partnerId: 'p1', log: (...a) => logs.push(a.join(' ')) })
  assert.equal(bad.error, '找不到這位夥伴的對話記錄'); assert.match(logs[0], /找不到對話檔 secret/)
  const ok = await runRecalc({ api: { usageRecalc: async () => ({ total: 7 }) }, partnerId: 'p1' })
  assert.deepEqual(ok, { ok: true, usage: { total: 7 } })
})

test('帳號信箱：用既有帳號列表查那台電腦使用中的帳號；查不到或不只一個走「帳號不明」；自訂設定資料夾的視窗不顯示', async () => {
  const { usageAccountOf } = await import('../../ui/lib/usage/usage-account.mjs')
  const e = (account, nodes) => ({ vendor: 'claude', account, plan: 'max', nodes, windows: [] })
  const roster = { accounts: [e('x@example.test', [{ node: 'M1', current: true }]), e('y@example.test', [{ node: 'M2', current: true }]), e('z@example.test', [{ node: 'M2', current: true }])] }
  const UNKNOWN = { vendor: 'claude', email: '', unknown: true }
  const MAIL = { vendor: 'claude', email: 'x@example.test' }
  // 走帳號頁同一份名冊：該台使用中帳號恰好一個才給信箱（本機旗標 false、旗標缺的遠端視窗都一樣）
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude', customConfig: false }, roster), MAIL)
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude' }, roster), MAIL, '旗標缺（遠端、本機未被掃到）→ 照顯示該台使用中帳號')
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude', customConfig: null }, roster), MAIL)
  assert.deepEqual(usageAccountOf({ node: 'M2', engine: 'claude' }, roster), UNKNOWN, '同一台兩個使用中＝不猜')
  assert.deepEqual(usageAccountOf({ node: 'M3', engine: 'claude' }, roster), UNKNOWN, '該台沒有使用中帳號')
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude' }, null), UNKNOWN, '名冊讀不到')
  assert.deepEqual(usageAccountOf({ engine: 'claude' }, roster), UNKNOWN, '舊後台沒有節點資料')
  // 已知用了自訂設定資料夾（本機橋回報 true）：不猜
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude', customConfig: true }, roster), UNKNOWN)
  assert.equal(usageAccountOf({ node: 'M1', engine: 'codex' }, roster), null)
  const v = usageView(F(), { account: { vendor: 'claude', email: '', unknown: true } })
  assert.equal(v.account.email, '帳號不明'); assert.doesNotMatch(JSON.stringify(v), /example/)
})

test('帳號旗標：本機用量帶 customConfig（usage 上）；只有 true 才帳號不明，false、沒帶、遠端都照名冊查；舊的 friend.customConfig 當後備', async () => {
  const { usageAccountOf } = await import('../../ui/lib/usage/usage-account.mjs')
  const { mergeLocalUsage } = await import('../../ui/lib/usage/usage-model.mjs')
  const roster = { accounts: [{ vendor: 'claude', account: 'x@example.test', plan: 'max', nodes: [{ node: 'M1', current: true }], windows: [] }] }
  const UNKNOWN = { vendor: 'claude', email: '', unknown: true }
  const withFlag = flag => ({ node: 'M1', engine: 'claude', usage: mergeLocalUsage(U(), { total: 9, here: 9, before: 0, sub: 0, cache_read: 0, age_s: 1, kept_old: false, ...(flag === undefined ? {} : { custom_config: flag }) }) })
  assert.deepEqual(usageAccountOf(withFlag(false), roster), { vendor: 'claude', email: 'x@example.test' }, '本機 false → 信箱')
  assert.deepEqual(usageAccountOf(withFlag(true), roster), UNKNOWN, '本機 true → 不明')
  const MAIL = { vendor: 'claude', email: 'x@example.test' }
  assert.deepEqual(usageAccountOf(withFlag(undefined), roster), MAIL, '本機沒帶旗標 → 照名冊顯示該台使用中帳號')
  assert.deepEqual(usageAccountOf(withFlag(null), roster), MAIL); assert.deepEqual(usageAccountOf(withFlag('false'), roster), MAIL)
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude', usage: U() }, roster), MAIL, '遠端（後台的用量沒有旗標）→ 照名冊顯示該台使用中帳號')
  assert.equal(withFlag(false).usage.customConfig, false); assert.equal(withFlag(undefined).usage.customConfig, null)
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude', customConfig: false, usage: U() }, roster), { vendor: 'claude', email: 'x@example.test' }, '後備')
  assert.deepEqual(usageAccountOf({ ...withFlag(true), customConfig: false }, roster), UNKNOWN, '用量上的 true 優先於後備')
})

test('ChatPane：帳號查詢拿到的是合併本機結果後的夥伴（本機 false 才有信箱）', async () => {
  const { usageAccountOf } = await import('../../ui/lib/usage/usage-account.mjs')
  const roster = { accounts: [{ vendor: 'claude', account: 'x@example.test', plan: 'max', nodes: [{ node: 'M1', current: true }], windows: [] }] }
  const run = async custom => {
    const api = { usageGet: async () => ({ total: 2_000_000, here: 700_000, before: 1_300_000, sub: 0, cache_read: 0, age_s: 5, kept_old: false, custom_config: custom }), usageRecalc: async () => null }
    const m = await mountPane(V => V.reactive({ friend: F({ node: 'M1' }), log: [], noBar: false, selfNode: 'M1', usageApi: api, usageAccount: f => usageAccountOf(f, roster) }))
    try { await settle(m); return m.find('.usage-mail')?.textContent } finally { m.unmount() }
  }
  assert.equal(await run(false), 'x@example.test')
  assert.equal(await run(true), '帳號不明')
})

test('接線守門：兩個電腦畫面與手機都把帳號查詢接進對話窗；電腦畫面接 usageApi 與本機交接次數', () => {
  assert.match(read('ui/pages/list/list.html'), /:usage-api="usageApi" :usage-account="usageAccount" :compact-limit="compactLimit"/)
  assert.match(read('ui/pages/chat/chat.html'), /:usage-api="usageApi"/)
  assert.match(read('ui/pages/m/m.html'), /:usage-account="usageAccount"/)
  assert.match(read('ui/lib/core/tauri.mjs'), /usage_get[\s\S]*usage_recalc/)
})

// ---- 欄寬固定（#2708 擁有者：「他們的寬看看能不能固定一下」）：每欄固定寬度、列與列對齊、狀態改變不跳動 ----
const cols = m => ['.usage-ctx', '.usage-compact', '.usage-tokens', '.usage-recalc'].map(sel => !!m.find(sel))
const STATES = {
  閒著: view(), 資料太舊: view(F({}, U({ ageSec: 7200 }))), 計算中: view(F(), { local: { running: true, error: '' } }),
  快滿: view(F({ contextPct: 91 }, U({ compact: 3 }))), 失敗: view(F({}, U({ calc: 'failed', calcError: 'x' }))), 非本機: view(F(), { isLocal: false }),
  次數未知: view(F({}, U({ compact: null, compactLimit: null }))), 百分比未知: view(F({ contextPct: null }, U({ ctxPct: null }))),
}

test('欄寬固定：各狀態（閒著、太舊、計算中、快滿、失敗、非本機、次數未知、百分比未知）四欄一個都不少，右側欄不被失敗文字擠掉', () => {
  for (const phone of [false, true]) for (const [name, v] of Object.entries(STATES)) {
    const m = mountComponent(UsageBar, { view: v, phone })
    try { assert.deepEqual(cols(m), [true, true, true, true], `${phone ? '手機' : '電腦'}「${name}」每一欄都要在原位`) } finally { m.unmount() }
  }
})

test('欄寬固定：沒資料的欄放「—」或淡色空槽佔位；計算中不顯示數字但欄位仍在', () => {
  const unk = mountComponent(UsageBar, { view: STATES.百分比未知 }), run = mountComponent(UsageBar, { view: STATES.計算中 }), bad = mountComponent(UsageBar, { view: STATES.失敗 }), ck = mountComponent(UsageBar, { view: STATES.次數未知 })
  try {
    assert.equal(unk.find('.usage-ctx .usage-ph').textContent, '—'); assert.ok(unk.find('.usage-ctx .usage-meter.is-pending'), '條位置是淡色空條')
    assert.equal(ck.find('.usage-compact b').textContent, '—')
    assert.ok(run.find('.usage-tokens .usage-meter.is-pending'), '計算中 token 位置是淡色空槽'); assert.equal(run.find('.usage-tokens b'), null)
    assert.equal(bad.find('.usage-tokens .usage-ph').textContent, '—')
  } finally { unk.unmount(); run.unmount(); bad.unmount(); ck.unmount() }
})

test('欄寬固定：電腦失敗時原本帳號那格改顯示紅字原因（單行、title 帶完整句），不是擠在右側欄裡；手機原因在條的下一行', () => {
  const d = mountComponent(UsageBar, { view: STATES.失敗 }), p = mountComponent(UsageBar, { view: STATES.失敗, phone: true })
  try {
    assert.equal(d.find('.usage-bad-desk').textContent, '重新計算沒有成功，請稍後再試'); assert.equal(d.find('.usage-bad-desk').getAttribute('title'), '重新計算沒有成功，請稍後再試')
    assert.equal(d.find('.usage-acct'), null, '失敗時帳號那格讓給原因'); assert.equal(d.find('.usage-tokens .usage-bad'), null)
    assert.equal(p.find('.usage-bad-phone').textContent, '重新計算沒有成功，請稍後再試'); assert.equal(p.find('.usage-bad-desk'), null)
    const kids = [...p.find('.usage-bar').children].map(e => e.className.split(' ')[0]); assert.equal(kids[kids.length - 1], 'usage-bad', '原因排在條的最後（CSS 另起一行）')
  } finally { d.unmount(); p.unmount() }
})

test('欄寬固定：樣式原文——各欄都有固定寬度宣告、帳號欄彈性＋省略號、失敗原因佔帳號格、手機各欄固定寬（拿掉就紅）', () => {
  const base = styleCss().replace(/\s+/g, ' '), css = MOBILE.replace(/\s+/g, ' ')
  assert.match(base, /\.usage-bar\{--usage-w-meter:96px;--usage-w-pct:4ch;--usage-w-compact:4ch;--usage-w-tokens:10ch;/)
  assert.match(base, /\.usage-ctx\{width:calc\(/); assert.match(base, /\.usage-ctx b\{flex:none;width:var\(--usage-w-pct\);text-align:right\}/)
  assert.match(base, /\.usage-compact\{width:calc\(/); assert.match(base, /\.usage-tokens\{width:calc\(/)
  assert.match(base, /\.usage-recalc\{[^}]*flex:none[^}]*width:24px/)
  assert.match(base, /\.usage-acct\{[^}]*flex:1 1 0;min-width:0/); assert.match(base, /\.usage-mail\{overflow:hidden;text-overflow:ellipsis/)
  assert.match(base, /\.usage-bad-desk\{flex:1 1 0;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis\}/)
  assert.match(base, /\.usage-compact b\{[^}]*border:1px solid transparent/, '琥珀底的框從頭就占著，亮不亮寬度都一樣')
  assert.doesNotMatch(base, /\.usage-meter\.is-pending\{width:56px/, '佔位不縮成另一種寬度')
  assert.match(css, /\.m-body \.usage-bar\{[^}]*--usage-w-compact:3ch;--usage-w-tokens:10ch/); assert.match(css, /\.m-body \.usage-ctx\{flex:1 1 0;width:auto;min-width:112px\}/)
  assert.doesNotMatch(css, /\.usage-tokens\{flex:0 1 auto/, '手機累積欄不隨內容伸縮')
})

// ---- 設計稿畫法（#2708 擁有者質疑「畫面沒照設計稿」）----
test('停住提示（電腦）：黑底圓角提示框，元件用 aria-describedby 指向它、不用原生 title；手機沒有提示框、保留 title', () => {
  const d = mountComponent(UsageBar, { view: STATES.快滿 }), p = mountComponent(UsageBar, { view: STATES.快滿, phone: true })
  try {
    const c = d.find('.usage-compact'), tip = d.find('.usage-compact .usage-tip')
    assert.equal(tip.getAttribute('role'), 'tooltip'); assert.equal(c.getAttribute('aria-describedby'), tip.getAttribute('id')); assert.equal(c.getAttribute('title'), null)
    const rc = d.find('.usage-recalc'); assert.equal(rc.getAttribute('aria-describedby'), d.find('.usage-recalc .usage-tip').getAttribute('id')); assert.equal(rc.getAttribute('title'), null)
    assert.equal(p.find('.usage-tip'), null); assert.equal(p.find('.usage-compact').getAttribute('title'), '已壓縮 3 次，請交接')
    const base = styleCss().replace(/\s+/g, ' ')
    assert.match(base, /\.usage-tip\{display:none;position:absolute;[^}]*border-radius:var\(--radius-1\)[^}]*background:var\(--kit-toast-bg\)/)
    assert.match(base, /\.usage-tip::after\{[^}]*border-top-color:var\(--kit-toast-bg\)/, '箭頭朝下指向元件')
    assert.match(base, /\.usage-item:hover>\.usage-tip,[^{]*focus-within>\.usage-tip[^{]*\{display:block\}/, '滑鼠停住或聚焦才出現')
  } finally { d.unmount(); p.unmount() }
})

test('沒有用量資料那一列：電腦左邊一定有帳號那一格（查不到寫「帳號不明」，Codex 用終端機圖示）、右邊「無用量資料」', () => {
  const codex = usageView(F({ engine: 'codex' }))   // 沒給帳號
  assert.deepEqual(codex.account, { vendor: 'codex', email: '帳號不明', unknown: true })
  const d = mountComponent(UsageBar, { view: codex })
  try {
    assert.ok(d.find('.usage-acct .usage-ic-vendor')); assert.equal(d.find('.usage-mail').textContent, '帳號不明'); assert.ok(d.find('.usage-none'))
    const kids = [...d.find('.usage-bar').children].map(e => e.className.split(' ')[0]); assert.ok(kids.indexOf('usage-acct') < kids.indexOf('usage-none'))
  } finally { d.unmount() }
  assert.equal(usageView(F({ engine: 'codex' }), { account: { vendor: 'codex', email: MAIL } }).account.email, MAIL, '查得到就放信箱')
})
