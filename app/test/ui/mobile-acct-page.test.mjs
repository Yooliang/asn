// 手機「選項」整頁改成電腦版同款的「設備與帳號」（10-24）：橫向設備頁籤 → 廠商卡片 → 帳號列。
// 資料用電腦版同一份整理函式（device-tree），手機只補它拿不到的差異；切換在帳號卡的設備列，結果原位顯示。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { acctPageTitle, acctDeviceTree, acctNeedsLoad, acctPickDevice, acctReportOf } from '../../ui/lib/mobile/mobile-acct.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { SWIPE_BLOCK_SELECTOR, tabLabel } from '../../ui/lib/mobile/mobile.mjs'
import { PAGE_TAB, acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { pageTitle } from '../../ui/lib/mobile/mobile-nav.mjs'
import { nodeTail } from '../../ui/lib/device/device-identity.mjs'
import { AsnDeviceRow } from '../../ui/parts/device-list.mjs'

const read = (...p) => fs.readFileSync(new URL(`../../${p.join('/')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const S = 'aaaaaaaa-0000-4000-8000-000000000001', W = 'bbbbbbbb-0000-4000-8000-000000000002', P = 'cccccccc-0000-4000-8000-000000000003', E = 'dddddddd-0000-4000-8000-000000000004'
const fr = (node, device, engine, o = {}) => ({ node, device, engine, kind: 'pc', status: 'online', id: `${node}/${engine}`, ...o })
const friends = [fr(S, '手機本機', 'asn', { kind: 'phone' }), fr(W, '工作機', 'claude'), fr(W, '工作機', 'gemini'), fr(P, '平板', 'claude', { kind: 'phone' }), fr(E, '舊電腦', 'claude', { status: 'offline' })]
const rep = (accounts, o = {}) => ({ loading: false, asnOnline: true, reportedAt: new Date().toISOString(), msg: '', list: accounts, ...o })
const REPORTS = { [W]: rep([{ vendor: 'claude', email: 'w1@x.test', plan: 'pro', current: true }, { vendor: 'claude', email: 'w2@x.test', plan: 'max', current: false }, { vendor: 'codex', email: 'c@x.test', plan: 'plus', current: true }]) }

test('整頁資料：用電腦版同一份整理函式（device-tree），廠商與帳號與直接呼叫一致', () => {
  const mine = acctDeviceTree({ friends, nodeOrder: [S, W, P, E], selfNode: S, reports: REPORTS })
  const desk = buildDeviceTree({ friends, nodeOrder: [S, W, P, E], selfNode: S, reports: Object.fromEntries(Object.entries(REPORTS).map(([k, r]) => [k, acctReportOf(r)])) })
  assert.deepEqual(mine.map(d => d.key), desk.map(d => d.key))
  const w = mine.find(d => d.key === W), dw = desk.find(d => d.key === W)
  assert.deepEqual(w.vendors.map(v => [v.key, v.accounts]), dw.vendors.map(v => [v.key, v.accounts]))
  assert.deepEqual(w.vendors.find(v => v.key === 'claude').accounts.map(a => a.email), ['w1@x.test', 'w2@x.test'])
  assert.deepEqual(w.vendors.find(v => v.key === 'codex').accounts.map(a => a.email), ['c@x.test'])
  assert.deepEqual(w.vendors.find(v => v.key === 'gemini').accounts, [], '沒回報的廠商是空陣列（畫面寫「目前未回報任何帳號」）')
  assert.equal(w.online, true)
  assert.equal(mine.find(d => d.key === E).online, false)
})

test('整頁資料：只有別台電腦的 Claude 可切換；手機只顯示；對方 ASN 離線時給提示', () => {
  const t = acctDeviceTree({ friends, nodeOrder: [S, W, P, E], selfNode: S, reports: { ...REPORTS, [P]: rep([{ vendor: 'claude', email: 'p1@x.test', current: true }, { vendor: 'claude', email: 'p2@x.test', current: false }]) } })
  const claudeOf = k => t.find(d => d.key === k).vendors.find(v => v.key === 'claude')
  assert.equal(claudeOf(W).switchable, true)
  assert.equal(claudeOf(P).switchable, false, '別支手機不提供切換')
  assert.equal(claudeOf(P).switchHint, '', '手機不顯示「ASN 沒有在線」那種誤導的提示')
  assert.equal(t.find(d => d.key === S).self, true)
  const off = acctDeviceTree({ friends, nodeOrder: [W], selfNode: S, reports: { [W]: rep([{ vendor: 'claude', email: 'a@x.test', current: true }, { vendor: 'claude', email: 'b@x.test' }], { asnOnline: false }) } })
  const c = off.find(d => d.key === W).vendors.find(v => v.key === 'claude')
  assert.equal(c.switchable, false)
  assert.match(c.switchHint, /沒有在線/)
})

test('整頁資料：本機是手機，本機沒名字也不叫「這台電腦」「這支手機」；整台沒回報＝空狀態；讀取中或失敗不當成有帳號', () => {
  const t = acctDeviceTree({ friends, nodeOrder: [S, W], selfNode: S, reports: {} })
  const me = t.find(d => d.self)
  assert.equal(me.label, '手機本機')
  assert.equal(acctDeviceTree({ friends: [{ ...friends[0], device: '' }], selfNode: S })[0].label, `手機（${nodeTail(S)}）`)
  assert.equal(me.vendors.length, 0); assert.ok(me.empty)
  const loading = acctDeviceTree({ friends, nodeOrder: [S, W], selfNode: S, reports: { [W]: { ...REPORTS[W], loading: true } } }).find(d => d.key === W)
  assert.equal(loading.vendors.find(v => v.key === 'claude').accounts.length, 0)
  const failed = acctDeviceTree({ friends, nodeOrder: [S, W], selfNode: S, reports: { [W]: rep([], { msg: '沒有權限' }) } }).find(d => d.key === W)
  assert.match(failed.reportedText, /讀取失敗/)
})

test('預設選哪個頁籤：指定的設備優先；指定不到選第一台別台設備；都沒有就第一個', () => {
  const t = acctDeviceTree({ friends, nodeOrder: [S, W, P, E], selfNode: S, reports: {} })
  assert.equal(acctPickDevice(t, W).key, W)
  assert.equal(acctPickDevice(t, E).key, E)
  assert.equal(acctPickDevice(t, 'zzz').key, W)
  assert.equal(acctPickDevice(t, '').key, W)
  assert.equal(acctPickDevice([t[0]], 'zzz').key, S)
  assert.equal(acctPickDevice([], 'x'), null)
  assert.equal(acctNeedsLoad(t.find(d => d.key === W)), true)
  assert.equal(acctNeedsLoad(t.find(d => d.self)), false, '本機不用讀遠端帳號')
  assert.equal(acctNeedsLoad(t.find(d => d.key === P)), false, '手機不讀')
  assert.equal(acctNeedsLoad(null), false)
})

test('還沒讀到或正在讀的回報不當成資料', () => {
  assert.equal(acctReportOf(undefined), undefined)
  assert.equal(acctReportOf({ ...REPORTS[W], loading: true }), undefined)
  assert.equal(acctReportOf({ ...REPORTS[W], msg: '壞了' }).error, '壞了')
})

test('整頁畫面接線（細部頁）：廠商卡片、帳號列、虛線未回報、離線偏灰、整台空狀態；設備列表與排序見 device-list-page.test.mjs', () => {
  const css = read('ui', 'themes/base/mobile.css')
  const rowStack = AsnDeviceRow.template.slice(AsnDeviceRow.template.indexOf('<li v-else'))
  assert.match(rowStack, /class="m-dv-detail"/)
  assert.match(rowStack, /m-dv-dot/)
  const listSrc = read('ui', 'parts', 'account-list.mjs')
  const listStack = listSrc.slice(listSrc.indexOf('<section v-else class="m-dv-my"'))
  assert.match(listStack, /vendorIconSvg\(v\.key\)/)
  assert.match(listStack, /v-for="a in v\.accounts"/)
  assert.equal(acctPageTitle('devices'), '設備')
  assert.equal(acctPageTitle('accounts'), '帳號')
  assert.equal(acctPageTitle('x'), '設備', '壞值當設備')
  assert.match(read('ui', 'lib', 'mobile/mobile-acct.mjs'), /from '\.\.\/device\/device-tree\.mjs'/)
  for (const sel of ['m-dv-list', 'm-dv-row', 'm-dv-body.off']) assert.ok(css.includes(`.${sel}`), `缺樣式 ${sel}`)
  assert.ok(read('ui', 'parts', 'account-card.css').includes('.asn-acct.is-stack'), '#2698：帳號卡的手機版面樣式在共用的 parts/account-card.css')
  for (const gone of ['m-dv-vendor', 'm-dv-none', 'm-dv-empty', 'm-dv-subbtn', 'm-dv-sw']) assert.ok(!css.includes(`.${gone}`), `#1860：沒人用的 ${gone} 樣式已刪`)
  assert.match(/\.m-dv-body\.off\{([^}]*)\}/.exec(css)[1], /grayscale/)
  assert.match(SWIPE_BLOCK_SELECTOR, /\.m-dv-grip/, '拖排序把手時不能被分頁手勢搶走')
})

test('流程行為：從夥伴列表進來直接開那台的細部頁；切換走設備列；導覽與分頁標籤維持', () => {
  assert.equal(pageTitle(acctPage()), '設備', '內頁標題（分頁列照樣標著底下那一格）')
  assert.equal(tabLabel('chats'), '對話')
})
