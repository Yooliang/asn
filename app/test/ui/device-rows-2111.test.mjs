// #2111 ② 帳號卡設備一台一列（含 #2110 原因判斷、#1858 已移除設備不畫）。
// 電腦（settings-panel）與手機（m.js／m.html）共用 account-roster.mjs 的 accountDeviceRows，這裡守住每種原因與「不畫」的條件。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { renderToString as ssrRender } from 'vue/server-renderer'
// 共用元件的插槽會在輸出裡留下片段標記（<!--[-->、<!--]-->），比對畫面文字前先拿掉
const renderToString = async app => (await ssrRender(app)).replace(/<!--\[-->|<!--\]-->/g, '')
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { DEVICE_BLOCK_REASON, DEVICE_ROW_TEXT, accountDeviceRows, accountInUse, rosterView } from '../../ui/lib/account/account-roster.mjs'
import { QUOTA_LINES } from '../../ui/lib/account/account-quota.mjs'
import { ACCT_SWITCH_REASON } from '../../ui/lib/mobile/mobile-acct.mjs'
import { styleCss } from '../helpers/ui-css.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NOW = Date.parse('2026-11-22T12:00:00Z')
const iso = ms => new Date(ms).toISOString()
const MAIL = 'z@example.test'
const OTHER = 'w@example.test'

const dev = (key, label, vendors, over = {}) => ({ key, label, self: false, hidden: false, removed: false, kind: '電腦', vendors, ...over })
const claude = (accounts, over = {}) => ({ key: 'claude', switchable: false, switchHint: '', accounts, ...over })
const acc = (email = MAIL, current = false, extra = {}) => ({ email, current, ...extra })
const rows = (devices, usedOn = [], opts = {}) => accountDeviceRows(devices, 'claude', MAIL, usedOn, opts)
const brief = r => r.map(x => [x.node, x.state, x.reason])
const used = (node, label, current = false) => ({ node, label, current })

test('#2110 本機帳號庫說這台在用這個帳號：那列一定是「使用中」，後台說沒人在用也一樣', () => {
  const devices = [dev('H', '家用機', [claude([acc(MAIL, true), acc(OTHER)])], { self: true })]
  assert.deepEqual(brief(rows(devices, [])), [['H', 'current', '']], '後台列表沒有這台，本機說在用')
  assert.deepEqual(brief(rows(devices, [used('H', '家用機', false)])), [['H', 'current', '']], '後台說不在用，以本機為準')
  const notUsing = [dev('H', '家用機', [claude([acc(MAIL, false), acc(OTHER, true)])], { self: true })]
  assert.deepEqual(brief(rows(notUsing, [used('H', '家用機', true)])), [['H', 'switch', '']], '本機說沒在用、後台說在用：以本機為準，可以切換')
})

test('#2110 每種不能切換的原因都說清楚、說怎麼辦；沒有籠統的「目前不能切換」', () => {
  const R = DEVICE_BLOCK_REASON
  const one = d => brief(rows([d], [used(d.key, d.label)]))
  assert.deepEqual(one(dev('W', '工作機', [claude([acc(), acc(OTHER)], { switchHint: '對方電腦的 ASN 沒有在線，無法切換' })])), [['W', 'offline', '']], '#2111 ⑥ ASN 沒開＝離線中，設備名下方不再寫原因')
  assert.equal(R.offline, 'ASN 尚未開啟')   // 舊常數仍給手機「切換到…」頁用
  assert.deepEqual(one(dev('W', '工作機', [claude([acc(MAIL, false, { incomplete: true }), acc(OTHER)], { switchable: true })])), [['W', 'blocked', '這台的登入沒完成，到那台重新登入這個帳號']])
  assert.deepEqual(one(dev('W', '工作機', [claude([acc()])])), [['W', 'blocked', R.single]])
  const grok = dev('H', '家用機', [{ key: 'grok', accounts: [acc()] }], { self: true })
  assert.deepEqual(brief(accountDeviceRows([grok], 'grok', MAIL, [])), [['H', 'blocked', R.single]])
  const gem = dev('W', '工作機', [{ key: 'gemini', accounts: [acc()] }])
  assert.deepEqual(brief(accountDeviceRows([gem], 'gemini', MAIL, [])), [['W', 'blocked', R.vendor]])
  assert.deepEqual(one(dev('P', '手機', [claude([acc(), acc(OTHER)])], { kind: '手機' })), [['P', 'blocked', R.phone]])
  // 其他未知（兩個帳號、沒有不在線的線索、卻切不了）→ 保底句；還沒收到那台回報、但後台說它用過 → 同一句
  assert.deepEqual(one(dev('W', '工作機', [claude([acc(), acc(OTHER)])])), [['W', 'blocked', '暫時切不了，請稍後再試']])
  assert.deepEqual(brief(rows([dev('W', '工作機', [])], [used('W', '工作機')])), [['W', 'blocked', '暫時切不了，請稍後再試']])
  assert.deepEqual(one(dev('W', '工作機', [claude([acc(), acc(OTHER)], { switchable: true })])), [['W', 'switch', '']])
  for (const t of [...Object.values(R), ...Object.values(ACCT_SWITCH_REASON), ...Object.values(DEVICE_ROW_TEXT)]) assert.ok(!t.includes('目前不能切換') && !/node|uuid/.test(t), t)
  for (const f of ['ui/lib/account/account-roster.mjs', 'ui/lib/mobile/mobile-acct.mjs', 'ui/lib/settings/settings-panel.mjs', 'ui/pages/m/m.html', 'ui/pages/m/m.js']) assert.ok(!read(f).includes('目前不能切換'), `${f} 不再有「目前不能切換」`)
})

test('#2111 切換中的那台：寫「切換中…」、不能按；別台不受影響；使用中的不會被蓋成切換中', () => {
  const devices = [
    dev('W', '工作機', [claude([acc(), acc(OTHER)], { switchable: true })]),
    dev('V', '備用機', [claude([acc(), acc(OTHER)], { switchable: true })]),
    dev('H', '家用機', [claude([acc(MAIL, true)])], { self: true }),
  ]
  assert.deepEqual(brief(rows(devices, [], { switchingNode: 'W' })), [['H', 'current', ''], ['W', 'busy', ''], ['V', 'switch', '']])
  assert.deepEqual(brief(rows(devices, [], { switchingNode: 'H' })).find(r => r[0] === 'H'), ['H', 'current', ''])
  assert.deepEqual({ ...DEVICE_ROW_TEXT }, { current: '使用中', switch: '切換', busy: '切換中…', blocked: '不能切換', offline: '離線中', readTip: '額度回報時間' })   // #2698：「額度回報」標籤拿掉，換成「N 天前」被停住／長按時的提示字
})

test('#1858 #2110 不列：已永久移除、已隱藏、設備代號在設備列表找不到的舊紀錄、沒登入這個帳號的設備', () => {
  const two = [acc(), acc(OTHER)]
  const devices = [
    dev('W', '工作機', [claude(two, { switchable: true })]),
    dev('R', '已移除', [claude(two, { switchable: true })], { removed: true }),
    dev('HID', '已隱藏', [claude(two, { switchable: true })], { hidden: true }),
    dev('N', '沒登入', [claude([acc('other@example.test'), acc(OTHER)], { switchable: true })]),
  ]
  const usedOn = [used('W', '工作機'), used('OLD', '舊代號', true), used('R', '已移除'), used('HID', '已隱藏'), used('N', '沒登入')]
  assert.deepEqual(rows(devices, usedOn).map(r => r.node), ['W'])
  assert.deepEqual(rows([dev('H', '家用機', [claude([acc('other@example.test')])], { self: true })], [used('H', '家用機', true)]), [], '本機有 Claude 帳號庫、庫裡沒這個帳號：就算後台（舊資料）說它在用也不畫（#2110 本機以帳號庫為準）')
  assert.deepEqual(rows([dev('W', '工作機', [claude([])])], [used('W', '工作機')]), [], '有回報、但沒有這個帳號＝沒登入')
})

test('#2110 設備列是「使用中」的唯一標示（#2698 起卡片頂端沒有「使用中」標籤），兩邊不互相矛盾', async () => {
  // 後台列表說沒有設備在用、本機帳號庫說家用機在用 → 那列是「使用中」；頂端不再有標籤
  const roster = { now: iso(NOW), accounts: [{ vendor: 'claude', account: MAIL, plan: 'pro', windows: [], seen_at: iso(NOW), seen_node: 'W', nodes: [{ node: 'W', current: false, reported_at: iso(NOW) }] }] }
  const my = rosterView(roster, { nodeLabel: n => ({ H: '家用機', W: '工作機' }[n] ?? ''), now: NOW })
  assert.equal(my.vendors[0].accounts[0].current, false, '後台說沒人在用')
  const devices = [
    dev('H', '家用機', [claude([acc(MAIL, true), acc(OTHER)])], { self: true }),
    dev('W', '工作機', [claude([acc(MAIL), acc(OTHER, true)], { switchable: true })]),
  ]
  globalThis.Vue = Vue
  const st = { devices, accounts: { list: [], current: null, busy: false, msg: '', allowSwitch: true }, myAccounts: my }
  const html = await renderToString(Vue.createSSRApp({ render: () => Vue.h(SettingsPanel, { st, catKey: 'accounts', meAv: '' }) }))
  assert.ok(!html.includes('dv-cur') && !/<header class="asn-acct-head">(?:(?!<\/header>)[^])*使用中/.test(html), '標頭沒有「使用中」標籤（#2698）')
  assert.ok(/class="asn-btn lv-secondary st-current fixed dv-devbtn"[^>]*disabled/.test(html) && html.includes('>使用中<'), '本機那列是使用中')
  assert.equal(accountInUse(rows([devices[1]]), true), false, '設備列沒有任何一列在用，頂端就不寫使用中')
  assert.equal(accountInUse([], true), true, '設備列表是空的才退回後台的說法')
  assert.equal(accountInUse([], false), false)
})

test('#2111 電腦與手機用同一個判斷函式、同一份文字：同一份輸入電腦畫面與共用函式的結果一致', async () => {
  const devices = [
    dev('H', '家用機', [claude([acc(MAIL, true), acc(OTHER)])], { self: true }),
    dev('W', '工作機', [claude([acc(), acc(OTHER)], { switchHint: '對方電腦的 ASN 沒有在線，無法切換' })]),
    dev('V', '備用機', [claude([acc(), acc(OTHER)], { switchable: true })]),
  ]
  const label = n => ({ H: '家用機', W: '工作機', V: '備用機' }[n] ?? '')
  const roster = { now: iso(NOW), accounts: [{ vendor: 'claude', account: MAIL, plan: 'pro', windows: [], seen_at: iso(NOW), seen_node: 'H', nodes: ['H', 'W', 'V'].map(n => ({ node: n, current: n === 'H', reported_at: iso(NOW) })) }] }
  const my = rosterView(roster, { nodeLabel: label, now: NOW })
  const expected = accountDeviceRows(devices, 'claude', MAIL, my.vendors[0].accounts[0].usedOn, { vendors: ['claude'] })
  globalThis.Vue = Vue
  const st = { devices, accounts: { list: [], current: null, busy: false, msg: '', allowSwitch: true }, myAccounts: my }
  const html = await renderToString(Vue.createSSRApp({ render: () => Vue.h(SettingsPanel, { st, catKey: 'accounts', meAv: '' }) }))
  const shown = [...html.matchAll(/<button[^>]*class="asn-btn lv-secondary(?: st-(current|busy|blocked))? fixed dv-devbtn"[^>]*>([^<]*)</g)].map(m => [m[1] ?? 'switch', m[2]])
  assert.deepEqual(shown, expected.map(r => [r.look || 'switch', DEVICE_ROW_TEXT[r.state]]))
  for (const r of expected.filter(x => x.reason)) assert.ok(html.includes(r.reason), `電腦畫面有原因：${r.reason}`)
  assert.deepEqual(expected.map(r => r.reason), ['', '', ''])
  // 手機的設備列也走同一個函式與同一份文字常數，沒有自己再寫一份判斷
  const mjs = jsSource('ui/pages/m/m.js'), mhtml = read('ui/pages/m/m.html'), panel = read('ui/lib/settings/settings-panel.mjs')
  assert.match(mjs, /accountDeviceRows\(acctDevs\.value, vendor, a\?\.account, a\?\.usedOn, \{ vendors: \['claude'\]/)
  assert.ok(!/deviceBlockReason|deviceButtons/.test(mjs + mhtml + panel), '舊的兩套判斷都拿掉了')
  assert.equal(ACCT_SWITCH_REASON.offline, DEVICE_BLOCK_REASON.offline)
  assert.equal(ACCT_SWITCH_REASON.incomplete, DEVICE_BLOCK_REASON.incomplete)
})

test('#2111 鈕的樣式：電腦 92×28、手機 100×40 固定尺寸靠右；使用中深灰、不能切換虛線；黃色不在這裡出現', () => {
  const css = styleCss(), card = read('ui/parts/account-card.css')
  // 尺寸與狀態色由共用按鈕（kit.css）負責：設備列的鈕是 fixed（92 寬）＋ st-current／st-busy／st-blocked，頁面樣式不再自己覆寫
  assert.doesNotMatch(css, /\.dv-devbtn\{|\.dv-devbtn\./, '頁面樣式不再覆寫設備鈕的尺寸與狀態色')
  assert.match(read('ui/themes/base/kit.css'), /\.asn-btn\.fixed\{width:92px\}[^]*\.m-body \.asn-btn\.fixed\{width:100px\}/)
  // #2698：電腦與手機同一份設備列樣式（parts/account-card.css）；黃色不在這裡出現（只有 relogin 狀態用 kit 的變數）
  const devBlock = card.slice(card.indexOf('.asn-acct-devs{'))
  assert.ok(devBlock.length > 200 && !/#ffd84d|#c79a00/.test(devBlock), '黃色留給重新登入')
})

test('#2110 → #2698 卡片頂端不再有「使用中」標籤：電腦與手機都拿掉 accountInUseOf／acctInUseOf 的接線（設備列的鈕才是準的）', () => {
  const html = read('ui/pages/m/m.html'), mjs = read('ui/pages/m/use-account-switch.mjs'), panel = read('ui/lib/settings/settings-panel.mjs')
  assert.doesNotMatch(read('ui/pages/m/m.js'), /acctInUseOf/)
  assert.doesNotMatch(mjs, /acctInUseOf/)
  assert.doesNotMatch(html, /acctInUseOf|m-dv-cur(?![\w-])/)
  assert.doesNotMatch(panel, /accountInUseOf|dv-cur(?![\w-])/)
})

test('#2111 手機 Claude 卡：後台說手機（P）在用、手機設備樹裡沒有 Claude 帳號庫，那列仍要列出且為使用中（CI 截圖 m-acct-cards 的同一份資料）', async () => {
  const { resetRoster, SMOKE_NOW } = await import('../smoke/smoke-lib.mjs')
  const my = rosterView(resetRoster(SMOKE_NOW), { nodeLabel: n => (n === 'P' ? '手機（P）' : ''), now: SMOKE_NOW })
  const a = my.vendors.find(v => v.key === 'claude').accounts[0]
  assert.deepEqual(a.usedOn.map(u => [u.node, u.current]), [['P', true]])
  // 這支手機：設備樹裡只有 Gemini（額度列表來的），沒有 Claude 這個廠商
  const phone = dev('P', '手機（P）', [{ key: 'gemini', accounts: [acc('me@example.com')] }], { self: true, kind: '手機' })
  const r = accountDeviceRows([phone], 'claude', 'me@example.com', a.usedOn, { vendors: ['claude'] })
  assert.deepEqual(brief(r), [['P', 'current', '']])
  assert.equal(r[0].self, true)
  assert.equal(accountInUse(r, false), true, '頂端「使用中」也在')
  // 手機不在用、也沒這個帳號：不畫；手機有這個帳號卻不在用：不能切換＋手機不能切換帳號
  assert.deepEqual(accountDeviceRows([phone], 'claude', 'me@example.com', [{ node: 'P', label: '手機（P）', current: false }], { vendors: ['claude'] }), [])
  const has = dev('P', '手機（P）', [claude([acc('me@example.com'), acc(OTHER)])], { self: true, kind: '手機' })
  assert.deepEqual(brief(accountDeviceRows([has], 'claude', 'me@example.com', [], { vendors: ['claude'] })), [['P', 'blocked', DEVICE_BLOCK_REASON.phone]])
})

// ---- #3196 某台電腦額度讀不到：那一台的設備列多一行白話原因與最後成功時間，恢復後自動消失（電腦、手機同一個 accountDeviceRows）----
// 資料從真的 rosterView 走一遍（後台 nodes[] 的 quota_fail、quota_ok_at → usedOn → 設備列的 quotaNote），不手造 usedOn
const QH = 3600_000
const Q_LABELS = { H: '家用機', W: '工作機', V: '備用機' }
const qNode = (node, over = {}) => ({ node, current: true, reported_at: iso(NOW - QH), ...over })
const qUsedOn = nodes => rosterView(
  { now: iso(NOW), accounts: [{ vendor: 'claude', account: MAIL, plan: 'claude_max', windows: [], seen_at: iso(NOW - QH), seen_node: 'W', nodes }] },
  { nodeLabel: n => Q_LABELS[n] ?? '', now: NOW },
).vendors[0].accounts[0].usedOn
const qDevices = (over = {}) => [
  dev('H', '家用機', [claude([acc(MAIL, true)])], { self: true }),
  dev('W', '工作機', [claude([acc(MAIL, true)])], over.W),
  dev('V', '備用機', [claude([acc(MAIL, true)])], over.V),
]
const qRows = (nodes, devices = qDevices(), opts = {}) => accountDeviceRows(devices, 'claude', MAIL, qUsedOn(nodes), { now: NOW, ...opts })
const qRow = (rs, node) => rs.find(r => r.node === node)
const Q_WANT = Object.freeze({
  timeout: '額度暫時讀不到（連線逾時，會自動重試）',
  rate_limited: '額度暫時讀不到（查詢太頻繁，會自動重試）',
  login_expired: '額度暫時讀不到（登入過期，在那台用這個帳號開一次 Claude 就會恢復）',
  unavailable: '額度暫時讀不到（Claude 暫時沒有回應，會自動重試）',
})
const Q_OLD_KEYS = ['current', 'label', 'look', 'node', 'reason', 'self', 'state']   // 沒有額度問題的設備列在這次修改前就是這幾個欄位

test('#3196 某台帶 quota_fail＋quota_ok_at：只有那一台那一列有原因與「最後成功讀到是 N 小時前」，其他台沒有這個欄位', () => {
  const rs = qRows([qNode('W', { quota_fail: 'timeout', quota_ok_at: iso(NOW - 3 * QH) }), qNode('V')])
  assert.equal(qRow(rs, 'W').quotaNote, '額度暫時讀不到（連線逾時，會自動重試），最後成功讀到是 3 小時前')
  for (const n of ['V', 'H']) assert.ok(!('quotaNote' in qRow(rs, n)), `${n} 沒有回報問題，不該有 quotaNote`)
  assert.deepEqual(Object.keys(qRow(rs, 'V')).sort(), Q_OLD_KEYS, '沒問題的那台和修改前的欄位完全一樣')
})

test('#3196 恢復（後台不再帶 quota_fail）：每一列與修改前逐字相同，沒有 quotaNote 這個鍵；帶了又恢復、第二次輸出也乾淨', () => {
  const failing = qRows([qNode('W', { quota_fail: 'unavailable', quota_ok_at: iso(NOW - QH) }), qNode('V')])
  assert.ok(qRow(failing, 'W').quotaNote, '前提：出問題時有那一行')
  const healed = qRows([qNode('W'), qNode('V')])
  assert.deepEqual(qRow(healed, 'W'), { node: 'W', label: '工作機', self: false, current: true, state: 'current', look: 'current', reason: '' })
  for (const r of healed) assert.deepEqual(Object.keys(r).sort(), Q_OLD_KEYS)
  // 後台沒帶、帶空字串、null、false、數字、物件：都當沒有問題
  for (const v of [undefined, '', null, false, 0, 5, {}, []]) {
    const rs = qRows([qNode('W', { quota_fail: v, quota_ok_at: iso(NOW - QH) })])
    assert.ok(!('quotaNote' in qRow(rs, 'W')), `quota_fail=${JSON.stringify(v)} 不該出現那一行`)
  }
  // 只帶了 quota_ok_at、沒有 quota_fail：不算有問題
  assert.ok(!('quotaNote' in qRow(qRows([qNode('W', { quota_ok_at: iso(NOW - QH) })]), 'W')))
})

test('#3196 四種 quota_fail 各自的白話原因；畫面上不放代碼、狀態碼；後台出現沒見過的字串時寫最後一種（其他）', () => {
  for (const [code, want] of Object.entries(Q_WANT)) {
    const rs = qRows([qNode('W', { quota_fail: code })])
    assert.equal(qRow(rs, 'W').quotaNote, want, code)
    assert.doesNotMatch(qRow(rs, 'W').quotaNote, /timeout|rate_limited|login_expired|unavailable|HTTP|\d{3}/, `${code}：不放代碼與狀態碼`)
  }
  assert.equal(qRow(qRows([qNode('W', { quota_fail: 'brand_new_reason' })]), 'W').quotaNote, Q_WANT.unavailable, '之後後台多一種原因、這邊還沒跟上：照樣告訴使用者讀不到')
  // 文案只從 QUOTA_LINES 引用（頁面不各寫一次）
  assert.deepEqual(Object.values(Q_WANT).sort(), [QUOTA_LINES.failTimeout, QUOTA_LINES.failRateLimited, QUOTA_LINES.failLoginExpired, QUOTA_LINES.failUnavailable].sort())
})

test('#3196 沒有 quota_ok_at（或解析不了）：只寫原因，不寫最後成功時間', () => {
  for (const at of [undefined, null, '', 'not-a-time', 123]) {
    const rs = qRows([qNode('W', { quota_fail: 'rate_limited', quota_ok_at: at })])
    assert.equal(qRow(rs, 'W').quotaNote, Q_WANT.rate_limited, `quota_ok_at=${JSON.stringify(at)}`)
  }
})

test('#3196 最後成功時間的說法：分鐘、小時、天（失敗退避最長 6 小時，久了才會到「N 天前」）', () => {
  const note = ms => qRow(qRows([qNode('W', { quota_fail: 'timeout', quota_ok_at: iso(NOW - ms) })]), 'W').quotaNote
  assert.equal(note(30 * 60_000), '額度暫時讀不到（連線逾時，會自動重試），最後成功讀到是 30 分鐘前')
  assert.equal(note(6 * QH), '額度暫時讀不到（連線逾時，會自動重試），最後成功讀到是 6 小時前')
  assert.equal(note(2 * 24 * QH), '額度暫時讀不到（連線逾時，會自動重試），最後成功讀到是 2 天前')
})

test('#3196 時間跟著呼叫時的現在走（opts.now）：同一筆資料過了兩小時，重畫就變成「5 小時前」', () => {
  const nodes = [qNode('W', { quota_fail: 'timeout', quota_ok_at: iso(NOW - 3 * QH) })]
  assert.match(qRow(qRows(nodes), 'W').quotaNote, /3 小時前$/)
  assert.match(qRow(qRows(nodes, qDevices(), { now: NOW + 2 * QH }), 'W').quotaNote, /5 小時前$/)
})

test('#3196 離線中的設備列不加原因（離線就是離線，不拿舊回報說話）：設備樹說離線、或對方 ASN 沒開都一樣', () => {
  const nodes = [qNode('W', { quota_fail: 'timeout', quota_ok_at: iso(NOW - QH) }), qNode('V', { quota_fail: 'timeout', quota_ok_at: iso(NOW - QH) })]
  const rs = qRows(nodes, qDevices({ W: { online: false }, V: { vendors: [claude([acc(MAIL, true)], { switchHint: '對方電腦的 ASN 沒有在線，無法切換' })] } }))
  for (const n of ['W', 'V']) {
    assert.equal(qRow(rs, n).state, 'offline', `前提：${n} 是離線中`)
    assert.ok(!('quotaNote' in qRow(rs, n)), `${n} 離線中不加原因`)
  }
})

test('#3196 能切換的、不能切換的、切換中的列也一樣有原因（不管按鈕是哪一種）', () => {
  const sw = [dev('W', '工作機', [claude([acc(MAIL, false), acc(OTHER, true)], { switchable: true })])]
  const bad = [qNode('W', { current: false, quota_fail: 'timeout' })]
  assert.deepEqual(brief(qRows(bad, sw)), [['W', 'switch', '']])
  assert.equal(qRow(qRows(bad, sw), 'W').quotaNote, Q_WANT.timeout)
  assert.equal(qRow(qRows(bad, sw, { switchingNode: 'W' }), 'W').quotaNote, Q_WANT.timeout, '切換中…')
  const blocked = [dev('W', '工作機', [claude([acc(MAIL, false)])])]
  assert.equal(qRow(qRows(bad, blocked), 'W').state, 'blocked')
  assert.equal(qRow(qRows(bad, blocked), 'W').quotaNote, Q_WANT.timeout)
})

test('#3196 登入過期（login_expired）：這一列已經寫了「登入已失效」就不重複；其他原因照寫；沒寫登入失效的列照寫', () => {
  const lostDev = over => [dev('W', '工作機', [claude([acc(MAIL, true, { loginFailed: true })], { relogin: { kind: 'remote' }, ...over })])]
  const expired = qRows([qNode('W', { quota_fail: 'login_expired', quota_ok_at: iso(NOW - QH) })], lostDev())
  assert.equal(qRow(expired, 'W').loginFailed, true, '前提：這一列有「登入已失效」')
  assert.equal(qRow(expired, 'W').reason, '登入已失效')
  assert.ok(!('quotaNote' in qRow(expired, 'W')), '登入已失效的列不再重複寫登入過期')
  // 現在沒辦法從這裡替那台重新登入（寫「到那台重新登入」）的那種寫法也是同一個規則
  const elsewhere = qRows([qNode('W', { quota_fail: 'login_expired' })], lostDev({ relogin: undefined }))
  assert.ok(qRow(elsewhere, 'W').reason.includes('登入已失效'))
  assert.ok(!('quotaNote' in qRow(elsewhere, 'W')))
  // 其他原因在登入失效的列上照寫（那是另一件事）
  const timeout = qRows([qNode('W', { quota_fail: 'timeout' })], lostDev())
  assert.equal(qRow(timeout, 'W').quotaNote, Q_WANT.timeout)
  // 設備樹沒說這一列登入失效（只有後台說額度的登入過期）：照寫
  const fine = qRows([qNode('W', { quota_fail: 'login_expired' })])
  assert.equal(qRow(fine, 'W').quotaNote, Q_WANT.login_expired)
})

test('#3196 設備樹還沒有這台的回報、只有後台說它用過這個帳號（沒有廠牌資料）：也能畫出原因', () => {
  const rs = qRows([qNode('W', { current: false, quota_fail: 'rate_limited' })], [dev('W', '工作機', [])])
  assert.equal(qRow(rs, 'W').state, 'blocked')
  assert.equal(qRow(rs, 'W').quotaNote, Q_WANT.rate_limited)
})
