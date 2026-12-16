// 手機「設備與帳號」內頁拆成「設備｜帳號」兩個分頁（todo-next-174 的 D，#650）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ACCT_SETTING_KEYS, MOBILE_SETTING_KEYS, SETTING_SHEET_KEYS, mobileSettingRows } from '../../ui/lib/mobile/mobile-settings.mjs'
import { ACCT_SWITCH_REASON, ACCT_TABS, acctSwitchTargets as targetsOf, acctTabOf, isListedSwitchTarget, isSwitchTarget } from '../../ui/lib/mobile/mobile-acct.mjs'
const SELF = 'PHONE'
const acctSwitchTargets = (devs, vendor, a, self = SELF) => targetsOf(devs, vendor, a, self)
import { settingPage, normalizePage, acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('設定清單：「設備」「帳號」兩列，各帶預設分頁進同一頁；摘要各寫各的', () => {
  assert.deepEqual(MOBILE_SETTING_KEYS.slice(0, 3), ['me', 'devices', 'accounts'])
  assert.deepEqual(ACCT_SETTING_KEYS, ['devices', 'accounts'])
  assert.ok(!SETTING_SHEET_KEYS.includes('devices') && !SETTING_SHEET_KEYS.includes('accounts'), '它們不是設定的一般分類頁')
  assert.equal(settingPage('devices'), null)
  assert.equal(settingPage('accounts'), null)
  assert.equal(normalizePage({ kind: 'setting', cat: 'accounts' }), null)
  assert.deepEqual(normalizePage({ kind: 'acct', node: '' }), acctPage(''))
  const rows = mobileSettingRows({ devices: [{ online: true }, { online: false }], accountCount: 4 })
  assert.deepEqual(rows.filter(r => ['devices', 'accounts'].includes(r.key)).map(r => [r.title, r.summary]), [['設備', '2 台設備，1 台在線'], ['帳號', '4 個帳號']])
  assert.equal(mobileSettingRows({}).find(r => r.key === 'accounts').summary, '各家 AI 的帳號與額度')
  assert.ok(!rows.some(r => r.title === '設備與帳號'))
})

test('頁標題跟著分頁：設備或帳號；看某台細部時是設備；畫面上沒有「設備與帳號」', () => {
  assert.doesNotMatch(read('ui/pages/list/list.html').replace(/<!--[\s\S]*?-->/g, ''), /設備與帳號/, '樣板（不含註解）沒有「設備與帳號」')
})

test('分頁：預設「設備」；壞值一律當設備', () => {
  assert.deepEqual(ACCT_TABS.map(t => [t.key, t.label]), [['devices', '設備'], ['accounts', '帳號']])
  assert.equal(acctTabOf('accounts'), 'accounts')
  for (const v of ['devices', '', 'x', null, undefined, 5, {}]) assert.equal(acctTabOf(v), 'devices', String(v))
})

const dev = (key, label, vendors, over = {}) => ({ key, label, self: false, hidden: false, removed: false, kind: '電腦', vendors, ...over })
const claude = (accounts, switchable = true) => ({ key: 'claude', switchable, accounts })
const acc = (email, current = false, extra = {}) => ({ email, current, ...extra })

test('帳號分頁的「切換到…」：能切的可以按；不能切的反灰並寫原因；正在用的、沒存這個帳號的、隱藏、移除、手機不列', () => {
  const a = { account: 'Z@Example.test' }
  const devs = [
    dev('W', '工作機', [claude([acc('w@example.test', true), acc('z@example.test')])]),
    dev('X', '舊電腦', [claude([acc('z@example.test', true)])]),               // 已在用
    dev('Y', '新電腦', [claude([acc('z@example.test')], false)]),               // 對方 ASN 沒在線／不可切換
    dev('I', '不完整', [claude([acc('z@example.test', false, { incomplete: true })])]),
    dev('H', '隱藏的', [claude([acc('z@example.test')])], { hidden: true }),
    dev('R', '移除的', [claude([acc('z@example.test')])], { removed: true }),
    dev('P', '手機', [claude([acc('z@example.test')])], { kind: '手機' }),
    dev('S', '這支手機', [claude([acc('z@example.test')])], { self: true }),
    dev('N', '沒這個帳號', [claude([acc('other@example.test')])]),
  ]
  assert.deepEqual(acctSwitchTargets(devs, 'claude', a), [
    { node: 'W', label: '工作機', enabled: true, reason: '' },
    { node: 'Y', label: '新電腦', enabled: false, reason: ACCT_SWITCH_REASON.unavailable },
    { node: 'I', label: '不完整', enabled: false, reason: ACCT_SWITCH_REASON.incomplete },
  ], '帳號比對不分大小寫；不能按的也列出來並寫原因；正在用的、沒存這個帳號的（#930）、隱藏、移除、手機不列')
  const off = dev('O', '離線的', [{ ...claude([acc('z@example.test'), acc('w@example.test')], false), switchHint: '對方電腦的 ASN 沒有在線，無法切換' }])
  assert.deepEqual(acctSwitchTargets([off], 'claude', a), [{ node: 'O', label: '離線的', enabled: false, reason: ACCT_SWITCH_REASON.offline }])
  assert.deepEqual(acctSwitchTargets([dev('Q', '沒 Claude', [])], 'claude', a), [], '沒有 Claude 的不列')
  assert.deepEqual(acctSwitchTargets([dev('A', '離線沒存', [{ ...claude([acc('w@example.test')], false), switchHint: 'x' }])], 'claude', a), [], '沒存過這個帳號的不列（#930：「這台沒有存這個帳號」在手機上會被讀成指手機）')
  assert.ok(Object.values(ACCT_SWITCH_REASON).every(t => !t.includes('目前不能切換')), '#2110 不再有籠統的「目前不能切換」')
  assert.deepEqual(acctSwitchTargets(devs, 'codex', a), [], '手機只有 Claude 能切換')
  assert.deepEqual(acctSwitchTargets([], 'claude', a), [])
  assert.deepEqual(acctSwitchTargets(null, 'claude', a), [])
  assert.deepEqual(acctSwitchTargets(devs, 'claude', null), [])
})

test('接線與樣板守門：openSetting 兩列都進同一頁並帶分頁、帳號分頁的切換走設備列、設備列有狀態行', () => {
  const css = read('ui/themes/base/mobile.css')
  assert.match(read('ui/parts/device-detail.mjs'), /<device-identity :identity="dev\.identity" :note="dev\.reportNote \? dev\.reportNote\.text : ''" :busy="Boolean\(dev\.reportNote && dev\.reportNote\.busy\)">/, '回報狀態那一行在詳情（#2158 改：不再是「還沒收到這台的回報」，改成讀取中／讀不到）')
  for (const cls of ['m-dv-seg', 'm-dv-segbtn', 'm-dv-dev'])assert.ok(css.includes(`.${cls}`), `mobile.css 要有 .${cls}`)
  assert.ok(!read('ui/lib/settings/settings-cats.mjs').replace(/\/\/.*$/gm, '').includes('設備與帳號'))
})

test('#930 帳號永遠不能切到這支手機自己：平台還沒讀到被當成電腦、帳號回報說它有這個帳號，都不列', () => {
  const mine = { account: 'w@example.test' }
  const claudeOn = (accounts) => ({ key: 'claude', switchable: true, switchHint: '', accounts })
  const self = { key: SELF, label: '這支手機', kind: '電腦', self: false, vendors: [claudeOn([{ email: 'w@example.test', current: false }])] }
  const other = { key: 'PC', label: '工作機', kind: '電腦', vendors: [claudeOn([{ email: 'w@example.test', current: false }])] }
  assert.deepEqual(acctSwitchTargets([self, other], 'claude', mine).map(t => t.node), ['PC'], '節點代號等於本機就不列，不看 kind')
  assert.deepEqual(acctSwitchTargets([{ ...self, self: true }, other], 'claude', mine).map(t => t.node), ['PC'])
  assert.deepEqual(targetsOf([self, other], 'claude', mine, ''), [], '還認不出這支手機是哪一台：一律不給切換')
  assert.equal(isSwitchTarget(other, SELF), true, '別台電腦照常能切')
  assert.equal(isSwitchTarget(self, SELF), false)
  assert.equal(isSwitchTarget({ key: 'OLD', kind: '手機' }, SELF), false, '別支手機也不行')
  assert.equal(isSwitchTarget(other, ''), false)
  assert.equal(isSwitchTarget(null, SELF), false)
})

test('#930 判斷分兩層：能不能切不看有沒有隱藏；帳號頁的清單才排掉已隱藏、已移除的', () => {
  const hidden = { key: 'H', label: '藏起來的', kind: '電腦', hidden: true }
  const removed = { key: 'X', label: '移除的', kind: '電腦', removed: true }
  assert.equal(isSwitchTarget(hidden, SELF), true, '已隱藏的電腦一樣能切')
  assert.equal(isSwitchTarget(removed, SELF), true)
  assert.equal(isListedSwitchTarget(hidden, SELF), false, '帳號頁不列已隱藏的')
  assert.equal(isListedSwitchTarget(removed, SELF), false, '帳號頁不列已移除的')
  assert.equal(isListedSwitchTarget({ key: 'PC', kind: '電腦' }, SELF), true)
  assert.equal(isListedSwitchTarget({ key: SELF, kind: '電腦' }, SELF), false, '本機兩層都不行')
  const claudeOn = { key: 'claude', switchable: true, switchHint: '', accounts: [{ email: 'w@example.test', current: false }] }
  assert.deepEqual(acctSwitchTargets([{ ...hidden, vendors: [claudeOn] }, { ...removed, vendors: [claudeOn] }], 'claude', { account: 'w@example.test' }), [], '帳號頁不列已隱藏、已移除的')
})
