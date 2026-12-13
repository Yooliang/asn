// #2708 用量列的畫面：電腦與手機共用的 UsageBar／UsageSheet、接進 ChatPane（取代「上次接收訊息」、正在發生的事照舊優先）、手機開關、樣式與守門。
// 真的掛載（happy-dom 不排版：尺寸與顏色用樣式原文檢查，真畫面用 test/smoke 或預覽頁截圖）。
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { UsageBar, UsageSheet } from '../../ui/lib/usage/usage-bar.mjs'
import { usageView } from '../../ui/lib/usage/usage-model.mjs'
import { AsnLookPanel } from '../../ui/parts/look-panel.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { styleCss } from '../helpers/ui-css.mjs'
import { currentResult, dismissResult } from '../../ui/lib/core/ui-kit.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const MAIL = 'x@example.test'
const U = (o = {}) => ({ has: true, account: null, ctxPct: null, compact: 2, compactLimit: 4, tokens: { total: 1_680_000, here: 410_000, before: 1_270_000, sub: 90_000, cacheRead: 37_770_000 }, ageSec: 60, device: '工作機', calc: 'idle', calcError: '', ...o })
const F = (o = {}, u = U()) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: 'a', engine: 'claude', status: 'idle', contextPct: 62, partnerId: 'p_' + 'a'.repeat(20), usage: u, ...o })
const view = (f = F(), o = {}) => usageView(f, { account: { vendor: 'claude', email: MAIL }, ...o })
const barText = m => { const c = m.find('.usage-bar').cloneNode(true); c.querySelectorAll('.usage-pop,.usage-bubble,.asn-hover-tip').forEach(e => e.remove()); return c.textContent.replace(/\s+/g, ' ').trim() }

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
  try { assert.ok(a.find('.usage-acct .usage-ic-vendor')); assertNoEl(a, '.usage-ic-claude'); assertNoEl(b, '.usage-acct') } finally { a.unmount(); b.unmount() }
})

test('長條顏色跟著百分比：黃、紅各一例；到了自動交接那一輪的數字帶琥珀色標記，且條上沒有「請交接」', () => {
  const y = mountComponent(UsageBar, { view: view(F({ contextPct: 75 })) })
  const r = mountComponent(UsageBar, { view: view(F({ contextPct: 91 }, U({ compact: 3, compactLimit: 4 }))) })
  try {
    assert.equal(y.find('.usage-meter i').className, 'tone-mid')
    assert.equal(r.find('.usage-meter i').className, 'tone-high')
    assert.ok(r.find('.usage-compact.is-hot')); assertNoEl(y, '.usage-compact.is-hot')
    assert.equal(r.find('.usage-compact .asn-hover-tip').textContent, '已壓縮 3 次，請交接'); assert.doesNotMatch(barText(r), /請交接/)
  } finally { y.unmount(); r.unmount() }
})

test('沒有用量資料：電腦＝帳號＋「無用量資料」，手機＝只有「無用量資料」；沒有長條、數字、旗子鈕與校準數字', () => {
  const v = view(F({ engine: 'codex' }))
  const d = mountComponent(UsageBar, { view: v, phone: false })
  const p = mountComponent(UsageBar, { view: v, phone: true })
  try {
    assert.equal(barText(d), `${MAIL}無用量資料`); assert.equal(barText(p), '無用量資料')
    for (const m of [d, p]) { assertNoEl(m, '.usage-meter'); assert.doesNotMatch(barText(m), /\b0\b/) }
  } finally { d.unmount(); p.unmount() }
})

test('資料太舊：只有累積圖示的角落有小黃點、明細裡「校準數字」旁寫「資料是 N 小時前的（電腦名）」；新資料沒有黃點；兩顆鈕都不變色', () => {
  const old = mountComponent(UsageBar, { view: view(F({}, U({ ageSec: 3 * 3600 }))) })
  const fresh = mountComponent(UsageBar, { view: view() })
  try {
    assert.ok(old.find('.usage-tokens .usage-tok-ic .usage-dot'), '黃點在累積圖示的角落')
    assert.match(old.find('.usage-pop-calib .usage-calib-aside').textContent, /資料是 3 小時前的（工作機）/)
    assertNoEl(fresh, '.usage-dot'); assert.doesNotMatch(fresh.find('.usage-pop-calib').textContent, /小時前/)
    assertNoEl(old, '.is-stale', '旗子鈕只有就地確認時才變琥珀色，資料太舊不變色'); assert.match(old.find('.usage-calib').className, /^asn-btn usage-calib$/, '校準數字鈕本身不變色、不加狀態')
  } finally { old.unmount(); fresh.unmount() }
})

test('計算中：累積那格改放佔位（沒有數字也沒有明細浮層）；手機抽屜裡「校準數字」鈕變淡並說明、點下去不發 recalc', async () => {
  const v = view(F(), { local: { running: true, error: '' } })
  const m = mountComponent(UsageBar, { view: v })
  const s = mountComponent(UsageSheet, { view: v })
  try {
    assertNoEl(m, '.usage-tokens b'); assert.ok(m.find('.usage-tokens .is-pending')); assertNoEl(m, '.usage-pop', '沒有數字就沒有明細浮層')
    const b = s.find('.usage-sheet-calib-btn')
    assert.ok(b.className.includes('st-busy')); assert.equal(b.getAttribute('aria-disabled'), 'true'); assert.match(s.find('.usage-sheet-calib .usage-calib-aside').textContent, /計算中…/)
    await s.trigger(b, 'click'); assert.equal((s.emitted('recalc') ?? []).length, 0)
  } finally { m.unmount(); s.unmount() }
})

test('失敗：條上數字照舊、不放紅字（原因走結果提示，抽屜裡留同一句，在「校準數字」鈕正上方）', () => {
  const m = mountComponent(UsageBar, { view: view(F({}, U({ calc: 'failed', calcError: 'ENOENT x' }))) })
  const sh = mountComponent(UsageSheet, { view: view(F({}, U({ calc: 'failed', calcError: 'ENOENT x' }))) })
  try {
    assertNoEl(m, '.usage-bad'); assert.ok(m.find('.usage-tokens b'), '數字保留')
    assert.equal(sh.find('.usage-sheet-bad').textContent, '找不到這位夥伴的對話記錄')
    const kids = [...sh.find('.usage-sheet').children].map(e => e.className.split(' ')[0])
    assert.equal(kids.indexOf('usage-sheet-bad'), kids.indexOf('usage-sheet-calib') - 1, '失敗那句緊貼在校準數字上面'); assert.ok(kids.indexOf('usage-sheet-bad') > kids.indexOf('usage-sheet-since-btn'), '重新起算鈕在更上面，不被校準失敗的句子夾在中間')
  } finally { m.unmount(); sh.unmount() }
})

test('非本機夥伴：明細裡的「校準數字」變灰，點了用結果提示說「要在這位夥伴所在的電腦上才能校準」，不發事件；旁邊也寫同一句；重新起算照樣能按', async () => {
  const m = mountComponent(UsageBar, { view: view(F(), { isLocal: false }) })
  try {
    const b = m.find('.usage-calib'); assert.ok(b.className.includes('st-blocked')); assert.equal(b.getAttribute('aria-disabled'), 'true')
    assert.match(m.find('.usage-pop-calib .usage-calib-aside').textContent, /要在這位夥伴所在的電腦上才能校準/)
    await m.trigger(b, 'click'); assert.equal((m.emitted('recalc') ?? []).length, 0)
    assert.deepEqual([currentResult().kind, currentResult().text], ['ok', '要在這位夥伴所在的電腦上才能校準'], '用結果提示說明（非本機是這版的限制，不是出錯，用一般提示色），不靜默')
    dismissResult(); await m.trigger(m.find('.usage-pop-since-btn'), 'click'); assert.equal(m.emitted('since').length, 1, '重新起算不受夥伴在哪台電腦限制'); assert.equal(currentResult().text, '')
  } finally { m.unmount(); dismissResult() }
})

test('電腦：條上沒有任何鈕；明細浮層裡的「重新起算」發 since、最底下的「校準數字」發 recalc；停住在累積那格才有明細浮層（沒有子代理那一行）；條上按其他地方什麼都不發', async () => {
  const m = mountComponent(UsageBar, { view: view(), phone: false })
  try {
    await m.trigger(m.find('.usage-pop-since-btn'), 'click'); assert.equal(m.emitted('since').length, 1); assert.equal((m.emitted('recalc') ?? []).length, 0, '重新起算不是校準')
    await m.trigger(m.find('.usage-calib'), 'click'); assert.equal(m.emitted('recalc').length, 1); assert.equal(m.emitted('since').length, 1)
    await m.trigger(m.find('.usage-ctx'), 'click'); assert.equal((m.emitted('open') ?? []).length, 0, '電腦版按條上沒有抽屜')
    const pop = m.find('.usage-pop'); assert.ok(pop)
    assert.deepEqual(m.findAll('.usage-pop .usage-row').map(r => r.querySelector('span').textContent), ['這位夥伴合計', '本視窗', '之前的視窗'])
    assert.doesNotMatch(pop.textContent, /子代理/, '設計稿沒有這一行，不畫')
    assert.match(pop.textContent, /不含重複讀取的 3,777 萬/)
    const kids = [...pop.children].map(e => e.className.split(' ')[0]); assert.equal(kids[kids.length - 1], 'usage-pop-calib', '「校準數字」在明細浮層最底下')
    assert.deepEqual(kids.slice(-3), ['usage-pop-cache', 'usage-pop-since', 'usage-pop-calib'], '重新起算在數字下面、校準數字更底下（主次靠位置）')
    assertNoEl(m, '.usage-ic-refresh', '↻ 不在了')
    assert.equal(m.findAll('.usage-bar button').filter(b => !b.closest('.usage-pop')).length, 0, '條上沒有任何鈕，鈕只在明細浮層裡'); assert.ok(m.find('.usage-pop-since-btn svg.usage-ic-flag'), '浮層裡的「重新起算」有旗子')
  } finally { m.unmount() }
})

test('手機：按條上任一處發 open（不放帳號、沒有浮層）；條上沒有任何鈕（重新起算與校準數字都在抽屜裡）', async () => {
  const m = mountComponent(UsageBar, { view: view(), phone: true })
  try {
    assertNoEl(m, '.usage-acct'); assertNoEl(m, '.usage-pop'); assert.equal(m.find('.usage-bar').getAttribute('role'), 'button')
    for (const sel of ['.usage-ctx', '.usage-compact', '.usage-tokens', '.usage-bar']) await m.trigger(m.find(sel), 'click')
    assert.equal(m.emitted('open').length, 4)
    assertNoEl(m, 'button', '手機條上不放鈕（條本來就擠，也避免誤碰）')
    assert.doesNotMatch(barText(m), new RegExp(MAIL))
  } finally { m.unmount() }
})

test('手機抽屜：帳號、累積 token 明細，接著整寬「重新起算」、最底小一點的「校準數字」；各發自己的事件；校準變灰時旁邊說明', async () => {
  const m = mountComponent(UsageSheet, { view: view() })
  try {
    const kids = [...m.find('.usage-sheet').children].map(e => e.className.split(' ')[0])
    assert.equal(kids[0], 'usage-sheet-grip', '頂端拖曳把手'); assert.equal(kids[1], 'usage-sheet-acct'); assert.equal(kids[kids.length - 1], 'usage-sheet-calib', '最底是校準數字')
    assert.ok(kids.indexOf('usage-sheet-since-btn') > 1 && kids.indexOf('usage-sheet-since-btn') < kids.length - 1, '重新起算在明細下面、校準數字上面')
    assert.ok(m.find('.usage-sheet-acct').textContent.includes(MAIL))
    assert.deepEqual(m.findAll('.usage-sheet .usage-row b').map(b => b.textContent), ['168 萬', '41 萬', '127 萬'])
    assert.match(m.find('.usage-sheet-foot').textContent, /不含重複讀取的 3,777 萬/)
    assert.equal(m.find('.usage-sheet-since-btn').textContent.trim(), '重新起算'); assert.ok(m.find('.usage-sheet-since-btn svg.usage-ic-flag'))
    assert.match(m.find('.usage-sheet-calib-btn').className, /asn-btn fixed/, '校準數字是共用的次要鈕、固定寬'); assert.equal(m.find('.usage-sheet-calib-btn').textContent.trim(), '校準數字'); assertNoEl(m, '.usage-sheet-calib-btn svg', '鈕裡沒有圖示')
    await m.trigger(m.find('.usage-sheet-since-btn'), 'click'); assert.equal(m.emitted('since').length, 1); assert.equal((m.emitted('recalc') ?? []).length, 0)
    await m.trigger(m.find('.usage-sheet-calib-btn'), 'click'); assert.equal(m.emitted('recalc').length, 1)
  } finally { m.unmount() }
  const b = mountComponent(UsageSheet, { view: view(F(), { isLocal: false }) })
  try {
    await b.trigger(b.find('.usage-sheet-calib-btn'), 'click'); assert.equal((b.emitted('recalc') ?? []).length, 0); assert.ok(b.find('.usage-sheet-calib-btn').className.includes('st-blocked'))
    assert.match(b.find('.usage-sheet-calib .usage-calib-aside').textContent, /要在這位夥伴所在的電腦上才能校準/, '原因寫在鈕旁邊')
    await b.trigger(b.find('.usage-sheet-since-btn'), 'click'); assert.equal(b.emitted('since').length, 1, '重新起算不用經過夥伴所在的電腦')
  } finally { b.unmount() }
})

test('手機抽屜：沒有用量資料時只有帳號與「無用量資料」，沒有按鈕', () => {
  const m = mountComponent(UsageSheet, { view: view(F({ engine: 'gemini' })) })
  try { assertNoEl(m, '.usage-sheet-since-btn'); assertNoEl(m, '.usage-sheet-calib'); assertNoEl(m, 'button'); assert.match(m.find('.usage-sheet').textContent, /無用量資料/) } finally { m.unmount() }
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
    assertNoEl(m, '.usage-bar'); assert.equal(m.find('.typing').textContent.trim(), '小文：處理中…')
    props.opNote = null; await settle(m)
    assert.ok(m.find('.typing.usage-strip .usage-bar'), '結束回到用量列')
  } finally { m.unmount() }
})

test('ChatPane：群組沒有用量列；手機關掉開關閒著時整條不顯示，但正在發生的事照樣顯示', async () => {
  const room = await mountPane(V => V.reactive({ friend: F({ room: true }), log: [], noBar: true }))
  try { assertNoEl(room, '.usage-bar') } finally { room.unmount() }
  let props
  const m = await mountPane(V => (props = V.reactive({ friend: F(), log: [], noBar: true, phone: true, usageBar: false, opNote: null })))
  try {
    assertNoEl(m, '.usage-bar'); assert.ok(m.find('.typing.usage-strip-off'), '底部沒有那一條')
    props.opNote = { phase: 'working', done: false, text: '小文：處理中…' }; await settle(m)
    assertNoEl(m, '.typing.usage-strip-off'); assert.match(m.find('.typing').textContent, /處理中/)
    props.opNote = null; props.usageBar = true; await settle(m)
    assert.ok(m.find('.usage-bar'), '打開開關回來')
  } finally { m.unmount() }
})

test('ChatPane：按「校準數字」走 usageApi.usageRecalc(夥伴代號)，算的時候累積那格改放佔位；沒接命令就在原處說明、不靜默', async () => {
  const calls = []; let release
  const api = { usageRecalc: id => new Promise(res => { calls.push(id); release = () => res({ ok: true }) }) }
  const f = F({ node: 'M1' })
  const m = await mountPane(V => V.reactive({ friend: f, log: [], noBar: true, selfNode: 'M1', usageApi: api }))
  try {
    const calib = m.find('.usage-calib'); for (let i = 0; i < 2; i++) calib.dispatchEvent(new m.window.MouseEvent('click', { bubbles: true }))   // 連按：兩下都在畫面重畫之前送出
    await settle(m)
    assert.deepEqual(calls, [f.partnerId], '連按兩下只送一次')
    assertNoEl(m, '.usage-tokens b'); assert.ok(m.find('.usage-tokens .is-pending'), '計算中累積那格是佔位')
    release(); await settle(m)
    assert.ok(m.find('.usage-tokens b')); assert.equal(calls.length, 1, '算完只算了一次')
  } finally { m.unmount() }
  const quiet = console.info; console.info = () => {}
  const n = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, selfNode: 'M1' }))
  try { await n.trigger(n.find('.usage-calib'), 'click'); await settle(n); assertNoEl(n, '.usage-bad'); assert.deepEqual([currentResult().kind, currentResult().text], ['fail', '目前還不能校準數字'], '失敗走結果提示'); dismissResult() } finally { n.unmount(); console.info = quiet }
})

test('ChatPane：帳號從 usageAccount 取，沒給就不顯示、不寫死', async () => {
  const a = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true, usageAccount: () => ({ vendor: 'claude', email: MAIL }) }))
  const b = await mountPane(V => V.reactive({ friend: F(), log: [], noBar: true }))
  try { assert.ok(a.find('.usage-mail').textContent === MAIL); assertNoEl(b, '.usage-acct') } finally { a.unmount(); b.unmount() }
})

// ---- 手機開關（設定→外觀）----
test('外觀頁：只有手機給 usageBar 才有「對話底部顯示用量列」開關，勾選跟著值，改了發事件；電腦沒有', async () => {
  const none = mountComponent(AsnLookPanel, { items: [{ key: 'skin' }], skin: 'aero', layout: 'split' })
  const on = mountComponent(AsnLookPanel, { items: [{ key: 'skin' }], skin: 'aero', layout: 'stack', usageBar: true })
  const off = mountComponent(AsnLookPanel, { items: [{ key: 'skin' }], skin: 'aero', layout: 'stack', usageBar: false })
  try {
    assertNoEl(none, '.asn-look-usage')
    assert.match(on.find('.asn-look-usage').textContent, /對話底部顯示用量列/)
    assert.equal(on.find('.asn-look-usage input').checked, true); assert.equal(off.find('.asn-look-usage input').checked, false)
    await off.trigger(off.find('.asn-look-usage input'), 'change', { checked: true })
    assert.deepEqual(off.emitted('usage-bar'), [[true]])
  } finally { none.unmount(); on.unmount(); off.unmount() }
})

// ---- 守門：樣式與手機頁 ----
const MOBILE = read('ui/themes/base/mobile.css'), LINE = read('ui/themes/line/line.css'), MODERN = read('ui/themes/modern/modern.css')
const usageRules = css => css.split('\n').filter(l => /\.usage-|is-usage/.test(l)).join('\n')

test('樣式：三種外觀都有；用量列的規則不寫死色碼；手機條上沒有鈕（也就沒有條上鈕的規則）；旗子鈕與列高', () => {
  const base = styleCss()
  assert.doesNotMatch(usageRules(base) + usageRules(MOBILE) + usageRules(LINE) + usageRules(MODERN), /#[0-9a-fA-F]{3,8}\b/, '顏色一律用主題變數')
  assert.match(base, /\.usage-meter i\.tone-ok\{background:var\(--usage-ok\)\}/); assert.match(base, /tone-mid\{background:var\(--usage-warn\)\}/); assert.match(base, /tone-high\{background:var\(--usage-bad\)\}/)
  assert.match(LINE, /data-skin="line"\]\{[^}]*--usage-ok:#17803f/); assert.match(MODERN, /data-skin="modern"\]\{[^}]*--usage-ok:#2f8a5c/); assert.match(base, /--usage-ok:#2f9a1a/)
  assert.doesNotMatch(MOBILE, /\.m-body \.usage-recalc|\.m-body \.usage-dot/, '手機條上不放鈕：條上鈕的規則拿掉了，小黃點跟著累積圖示、不用手機專屬的位置'); assert.doesNotMatch(MOBILE, /\.m-body \.usage-(?:strip|bar)\{[^}]*min-height/, '手機用量列的高度不另外定（跟電腦一樣是 --bar-h，見 bottom-bar-height 測試）')
  assert.doesNotMatch(base + MOBILE, /\.usage-recalc/, '條尾的鈕樣式整個拿掉（鈕只在明細裡）')
  assert.match(base, /\.usage-pop-since-btn\.is-stale,\.usage-sheet-since-btn\.is-stale\{background:var\(--usage-btnw-bg\)/, '明細裡的重新起算：電腦浮層與手機抽屜同一組規則（確認時琥珀色）')
  assert.match(base, /\.usage-dot\{/)
  assert.match(base, /^\.usage-strip-off\{display:none\}/m)
})

test('手機頁：對話傳 usageBar 與 @usage-open、有用量抽屜、「⋯」選單的「用量」只在關掉時出現、設定→外觀有開關', () => {
  const html = read('ui/pages/m/m.html')
  assert.match(html, /:usage-bar="usageBar" :usage-account="usageAccount" @usage-open="openUsage"/)
  assert.match(html, /nav\.sheet === 'usage' && usageSheetView/)
  assert.match(read('ui/parts/phone-frame.mjs'), /<button v-if="view\.usage" type="button" class="m-ops-item usage-menu-item" @click="\$emit\('pick', \{ kind: 'usage', key: 'usage' \}\)">/)
  assert.match(read('ui/pages/m/m.js'), /usage: usageMenuShown\.value \? \{ label: USAGE_TEXT\.sheetTitle \} : null/)
  assert.match(read('ui/pages/m/m.js'), /phonePickOps = \(\{ kind, key \} = \{\}\) => \{ if \(kind === 'usage'\) pickUsage\(\)/)
  assert.match(html, /<asn-look-panel [^>]*:usage-bar="usageBar"[^>]*@usage-bar="setUsageBar"/)
  const sheet = html.indexOf("nav.sheet === 'usage'"); assert.ok(sheet > html.indexOf("nav.sheet === 'ops'"))
})

test('舊的「上次接收訊息」在最下面那一條拿掉了（用量列取代）', () => {
  assert.doesNotMatch(read('ui/lib/chat/chatpane/template.mjs'), /上次接收訊息是/)
})

test('手機失敗狀態：條不變高、只有一列（沒有紅字那一行，原因走結果提示），各欄與其他狀態同位', () => {
  const m = mountComponent(UsageBar, { view: view(F({}, U({ calc: 'failed', calcError: 'ENOENT x' }))), phone: true })
  try {
    assertNoEl(m, '.usage-bad'); assert.ok(!m.find('.usage-bar').getAttribute('class').includes('has-fail')); assert.ok(m.find('.usage-ctx b').textContent.includes('62%'))
    const css = MOBILE.replace(/\s+/g, ' ')
    assert.doesNotMatch(css, /has-fail|usage-bad-phone/); assert.match(css, /\.m-body \.usage-ctx b\{flex:none;min-width:3ch/)
  } finally { m.unmount() }
})

test('舊記錄已不在這台電腦（kept_old）：資料留著，但浮層與抽屜都不畫那句備註（設計稿沒有）', () => {
  const v = view(F({}, U({ keptOld: true })))
  const d = mountComponent(UsageBar, { view: v }), s = mountComponent(UsageSheet, { view: v }), n = mountComponent(UsageBar, { view: view() })
  try {
    for (const m of [d, s, n]) { assertNoEl(m, '.usage-kept-old'); assert.doesNotMatch(m.find('.usage-pop, .usage-sheet')?.textContent ?? '', /舊記錄|沿用/) }
    assert.equal(v.tokens.keptOld, undefined, '備註字從畫面資料拿掉')
    // 鑑別力：標了 kept_old 與沒標的，浮層與抽屜整段畫面逐字一樣（有人把備註節點加回來，不管 class 與字怎麼寫都會紅）
    const v0 = view(F({}, U({ keptOld: false })))
    const [d0, s0] = [mountComponent(UsageBar, { view: v0 }), mountComponent(UsageSheet, { view: v0 })]
    try {
      const norm = el => el.container.innerHTML.replace(/hover-tip-\d+/g, 'hover-tip-N')   // 停住提示的序號每次掛載遞增，不算內容
      assert.equal(norm(d), norm(d0), '電腦：有沒有標 kept_old 畫面一樣')
      assert.equal(norm(s), norm(s0), '手機抽屜：有沒有標 kept_old 畫面一樣')
    } finally { d0.unmount(); s0.unmount() }
  } finally { d.unmount(); s.unmount(); n.unmount() }
})

test('自動交接次數：後台不帶就用本機設定值補；本機也沒有就不亮琥珀（#2728：用量要到 90% 才亮，所以這幾例的夥伴用量放 91%）', () => {
  const noLimit = U({ compact: 3, compactLimit: null })
  assert.equal(usageView(F({ contextPct: 91 }, noLimit), { compactLimit: 3 }).compact.hot, true)
  assert.equal(usageView(F({ contextPct: 91 }, noLimit), { compactLimit: 5 }).compact.hot, false)
  assert.equal(usageView(F({ contextPct: 91 }, noLimit)).compact.hot, false)
  assert.equal(usageView(F({ contextPct: 91 }, U({ compact: 3, compactLimit: 5 })), { compactLimit: 2 }).compact.hot, false, '後台有帶的以後台為準（用本機的 2 會亮，用後台的 5 不亮）')
  assert.equal(usageView(F({ contextPct: 62 }, noLimit), { compactLimit: 3 }).compact.hot, false, '同一組次數與設定，用量只有 62%：先前會亮，現在不亮（與自動交接同一個判斷）')
})

test('ChatPane：本機夥伴用 usage_get 的數字蓋過同步來的；校準數字回的新數字立刻換上；資料有標 kept_old 也不畫備註', async () => {
  const gets = []
  const api = { usageGet: async id => { gets.push(id); return { total: 2_000_000, here: 700_000, before: 1_300_000, sub: 0, cache_read: 0, age_s: 5, kept_old: true } }, usageRecalc: async () => ({ total: 2_500_000, here: 900_000, before: 1_600_000, sub: 0, cache_read: 0, age_s: 0, kept_old: false }) }
  const f = F({ node: 'M1' })
  const m = await mountPane(V => V.reactive({ friend: f, log: [], noBar: true, selfNode: 'M1', usageApi: api }))
  try {
    await settle(m)
    assert.deepEqual(gets, [f.partnerId]); assert.match(m.find('.usage-tokens b').textContent, /200 萬/, "本機比後台大：用本機的合計")
    assert.ok(m.find('.usage-pop'), '明細浮層在'); assert.doesNotMatch(m.find('.usage-pop').textContent, /舊記錄|沿用|已不在/, '資料有標 kept_old 也不畫備註（斷言浮層文字，不是不存在的 class）')
    await m.trigger(m.find('.usage-calib'), 'click'); await settle(m)
    assert.match(m.find('.usage-tokens b').textContent, /250 萬/); assert.doesNotMatch(m.find('.usage-pop').textContent, /舊記錄|沿用|已不在/)
  } finally { m.unmount() }
})

test('ChatPane：非本機夥伴不讀本機命令、用後台那份；「校準數字」灰掉並說明在別台電腦', async () => {
  let called = 0
  const api = { usageGet: async () => { called++; return { total: 1, here: 1, before: 0, sub: 0, cache_read: 0, age_s: 0, kept_old: false } }, usageRecalc: async () => { called++ } }
  const m = await mountPane(V => V.reactive({ friend: F({ node: 'M2' }), log: [], noBar: true, selfNode: 'M1', usageApi: api }))
  try {
    await settle(m)
    assert.equal(called, 0); assert.match(m.find('.usage-tokens b').textContent, /168 萬/)
    assert.equal(m.find('.usage-calib').getAttribute('aria-disabled'), 'true')
    assert.match(m.find('.usage-pop-calib .usage-calib-aside').textContent, /要在這位夥伴所在的電腦上才能校準/)
    await m.trigger(m.find('.usage-calib'), 'click'); await settle(m); assert.equal(called, 0)
    assert.deepEqual([currentResult().kind, currentResult().text], ['ok', '要在這位夥伴所在的電腦上才能校準'], '非本機按灰鈕：結果提示說原因（一般提示色，不是紅邊），不靜默')
  } finally { m.unmount(); dismissResult() }
})

test('ChatPane：自動交接次數從本機設定（compactLimit）補，只對本機夥伴；沒給就不亮琥珀；用量低（#2728）也不亮', async () => {
  const hot = u => mountPane(V => V.reactive({ friend: F({ node: 'M1', contextPct: 91 }, U({ compact: 3, compactLimit: null })), log: [], noBar: true, selfNode: 'M1', ...u }))
  const a = await hot({ compactLimit: 3 }), b = await hot({}), c = await mountPane(V => V.reactive({ friend: F({ node: 'M2', contextPct: 91 }, U({ compact: 3, compactLimit: null })), log: [], noBar: true, selfNode: 'M1', compactLimit: 3 }))
  const low = await mountPane(V => V.reactive({ friend: F({ node: 'M1', contextPct: 50 }, U({ compact: 3, compactLimit: null })), log: [], noBar: true, selfNode: 'M1', compactLimit: 3 }))
  try { assert.ok(a.find('.usage-compact.is-hot')); assertNoEl(b, '.usage-compact.is-hot'); assertNoEl(c, '.usage-compact.is-hot', '別台電腦的設定不是這台的'); assertNoEl(low, '.usage-compact.is-hot', '輪數到了但用量只有 50%：不亮') } finally { a.unmount(); b.unmount(); c.unmount(); low.unmount() }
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
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude', usage: { customConfig: false } }, roster), MAIL)
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude' }, roster), MAIL, '旗標缺（舊版電腦端、本機未被掃到）→ 照顯示該台使用中帳號')
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude', usage: { customConfig: null } }, roster), MAIL)
  assert.deepEqual(usageAccountOf({ node: 'M2', engine: 'claude' }, roster), UNKNOWN, '同一台兩個使用中＝不猜')
  assert.deepEqual(usageAccountOf({ node: 'M3', engine: 'claude' }, roster), UNKNOWN, '該台沒有使用中帳號')
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude' }, null), UNKNOWN, '名冊讀不到')
  const seenOnly = { vendor: 'claude', account: 'seen@example.test', plan: 'max', nodes: [], seen_node: 'M1', windows: [] }
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude' }, { accounts: [seenOnly] }), UNKNOWN, '只被這台讀過（seen_node、nodes 空）不是使用中：不能顯示它的信箱')
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude' }, { accounts: [seenOnly, ...roster.accounts] }), MAIL, '同台另有真正使用中的帳號：只看使用中那一個，不因多一個只被讀過的而變帳號不明')
  assert.deepEqual(usageAccountOf({ engine: 'claude' }, roster), UNKNOWN, '舊後台沒有節點資料')
  // 已知用了自訂設定資料夾（本機橋回報 true）：不猜
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude', usage: { customConfig: true } }, roster), UNKNOWN)
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude', customConfig: true }, roster), MAIL, '夥伴物件上的舊 customConfig 沒人設定，不再當後備（#2716）')
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'codex' }, roster), { vendor: 'codex', email: '', unknown: true }, '名冊裡沒有 Codex 的使用中帳號＝帳號不明（不再是 null）')
  const v = usageView(F(), { account: { vendor: 'claude', email: '', unknown: true } })
  assert.equal(v.account.email, '帳號不明'); assert.doesNotMatch(JSON.stringify(v), /example/)
})

test('帳號旗標：本機用量帶 customConfig（usage 上）；只有 true 才帳號不明，false、沒帶都照名冊查；遠端的旗標隨後台用量帶來（#2716）', async () => {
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
  assert.deepEqual(usageAccountOf({ node: 'M1', engine: 'claude', usage: U() }, roster), MAIL, '遠端、舊後台沒帶旗標 → 照名冊顯示該台使用中帳號')
  assert.equal(withFlag(false).usage.customConfig, false); assert.equal(withFlag(undefined).usage.customConfig, null)
  assert.deepEqual(usageAccountOf({ ...withFlag(true), customConfig: false }, roster), UNKNOWN, '只看用量上的旗標')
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

test('遠端視窗：後台用量帶 custom_config＝true 就帳號不明，false 或沒帶照名冊；拿掉後台旗標的讀法就會顯示錯的帳號（#2716）', async () => {
  const { usageAccountOf } = await import('../../ui/lib/usage/usage-account.mjs')
  const { usageOf } = await import('../../ui/lib/roster/roster.mjs')
  const roster = { accounts: [{ vendor: 'claude', account: 'x@example.test', plan: 'max', nodes: [{ node: 'M2', current: true }], windows: [] }] }
  const remote = extra => ({ node: 'M2', engine: 'claude', usage: usageOf({ here: 10, before: 0, total: 10, compact: null, age_s: 3, ...extra }) })
  assert.equal(remote({ custom_config: true }).usage.customConfig, true)
  assert.deepEqual(usageAccountOf(remote({ custom_config: true }), roster), { vendor: 'claude', email: '', unknown: true })
  assert.deepEqual(usageAccountOf(remote({ custom_config: false }), roster), { vendor: 'claude', email: 'x@example.test' })
  assert.deepEqual(usageAccountOf(remote({}), roster), { vendor: 'claude', email: 'x@example.test' }, '舊版電腦端沒上傳旗標')
  for (const odd of ['true', 1, null]) assert.equal(remote({ custom_config: odd }).usage.customConfig, null, String(odd))
  assert.equal(remote({}).usage.compact, null, '缺壓縮次數的列照樣有 token 用量')
  assert.equal(remote({}).usage.tokens.total, 10)
})

test('ChatPane：遠端視窗＋名冊有使用中帳號：後台旗標 true 顯示帳號不明、false 顯示信箱（不讀本機用量）', async () => {
  const { usageAccountOf } = await import('../../ui/lib/usage/usage-account.mjs')
  const roster = { accounts: [{ vendor: 'claude', account: 'x@example.test', plan: 'max', nodes: [{ node: 'M2', current: true }], windows: [] }] }
  const run = async custom => {
    const api = { usageGet: async () => { throw new Error('遠端視窗不該讀本機用量') }, usageRecalc: async () => null }
    const m = await mountPane(V => V.reactive({ friend: F({ node: 'M2' }, U({ customConfig: custom })), log: [], noBar: false, selfNode: 'M1', usageApi: api, usageAccount: f => usageAccountOf(f, roster) }))
    try { await settle(m); return m.find('.usage-mail')?.textContent } finally { m.unmount() }
  }
  assert.equal(await run(true), '帳號不明')
  assert.equal(await run(false), 'x@example.test')
})

test('ChatPane：本機旗標由 false 變 true，下一輪重讀帳號就變帳號不明；之後讀不到本機用量，改看後台旗標、不沿用舊的 false（#2716）', async () => {
  const { usageAccountOf } = await import('../../ui/lib/usage/usage-account.mjs')
  const { USAGE_TICK_MS } = await import('../../ui/lib/chat/chatpane/pane-usage.mjs')
  const roster = { accounts: [{ vendor: 'claude', account: 'x@example.test', plan: 'max', nodes: [{ node: 'M1', current: true }], windows: [] }] }
  const base = { total: 2_000_000, here: 700_000, before: 1_300_000, sub: 0, cache_read: 0, age_s: 5, kept_old: false }
  let reply = { ...base, custom_config: false }
  const api = { usageGet: async () => { if (reply instanceof Error) throw reply; return reply }, usageRecalc: async () => null }
  const info = mock.method(console, 'info', () => {})
  mock.timers.enable({ apis: ['setInterval'] })
  const m = await mountPane(V => V.reactive({ friend: F({ node: 'M1' }, U({ customConfig: true })), log: [], noBar: false, selfNode: 'M1', usageApi: api, usageAccount: f => usageAccountOf(f, roster) }))
  try {
    await settle(m)
    assert.equal(m.find('.usage-mail')?.textContent, 'x@example.test', '本機說不是自訂，蓋過後台')
    reply = { ...base, custom_config: true }
    mock.timers.tick(USAGE_TICK_MS); await settle(m)
    assert.equal(m.find('.usage-mail')?.textContent, '帳號不明', '旗標由 false 變 true')
    reply = { ...base, custom_config: false }
    mock.timers.tick(USAGE_TICK_MS); await settle(m)
    assert.equal(m.find('.usage-mail')?.textContent, 'x@example.test')
    reply = new Error('夥伴已關閉')
    mock.timers.tick(USAGE_TICK_MS); await settle(m)
    assert.equal(m.find('.usage-mail')?.textContent, '帳號不明', '讀不到就改用後台的旗標（true）')
    assert.equal(info.mock.callCount(), 1)
  } finally { m.unmount(); mock.timers.reset(); info.mock.restore() }
})

test('ChatPane：獨立對話視窗的接法（名單快照有信箱）遇到本機自訂資料夾也顯示帳號不明，與內嵌窗格一致（不顯示該台使用中帳號＝錯帳號）', async () => {
  const { usageAccountFromShare } = await import('../../ui/lib/usage/usage-account.mjs')
  const share = { 'M1/p1': { vendor: 'claude', email: 'x@example.test' } }
  const run = async custom => {
    const api = { usageGet: async () => ({ total: 2_000_000, here: 700_000, before: 1_300_000, sub: 0, cache_read: 0, age_s: 5, kept_old: false, custom_config: custom }), usageRecalc: async () => null }
    const m = await mountPane(V => V.reactive({ friend: F({ id: 'M1/p1', node: 'M1' }), log: [], noBar: false, selfNode: 'M1', usageApi: api, usageAccount: f => usageAccountFromShare(f, share) }))
    try { await settle(m); return m.find('.usage-mail')?.textContent } finally { m.unmount() }
  }
  assert.equal(await run(false), 'x@example.test'); assert.equal(await run(true), '帳號不明', '快照有信箱也不能顯示')
})

test('接線守門：兩個電腦畫面與手機都把帳號查詢接進對話窗；電腦畫面接 usageApi 與本機交接次數', () => {
  assert.match(read('ui/pages/list/list.html'), /:usage-api="usageApi" :usage-account="usageAccount" :compact-limit="compactLimit"/)
  assert.match(read('ui/pages/chat/chat.html'), /:usage-api="usageApi"/)
  assert.match(read('ui/pages/m/m.html'), /:usage-account="usageAccount"/)
  assert.match(read('ui/lib/core/tauri.mjs'), /usage_get[\s\S]*usage_recalc/)
})
