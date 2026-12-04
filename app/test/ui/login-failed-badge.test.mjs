// 登入失效標示（0.1.113）：帳號回報帶 login_failed／login_incomplete，手機帳號頁那台那個帳號要標出來。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { CURRENT_FAILED_ARIA, CURRENT_LABEL, INCOMPLETE_LABEL, LOGIN_FAILED_LABEL, loginFailed } from '../../ui/lib/account/claude-accounts.mjs'

const read = (...p) => fs.readFileSync(new URL(`../../${p.join('/')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NOW = Date.parse('2026-10-31T12:00:00Z')
const friends = [{ node: 'S', device: '手機', engine: 'asn', kind: 'phone' }, { node: 'W', device: '工作機', engine: 'claude', kind: 'pc', status: 'online' }]
const accountsOf = list => {
  const reports = { W: { loading: false, asnOnline: true, reportedAt: new Date(NOW).toISOString(), msg: '', list } }
  return acctDeviceTree({ friends, nodeOrder: ['S', 'W'], selfNode: 'S', reports, now: NOW }).find(d => d.key === 'W').vendors.find(v => v.key === 'claude').accounts
}

test('標籤是純繁體中文：登入失效、登入不完整', () => {
  assert.equal(LOGIN_FAILED_LABEL, '登入失效')
  assert.equal(INCOMPLETE_LABEL, '登入不完整')
})

test('回報帶 login_failed:true 的帳號標登入失效；false、沒帶、非布林都不標', () => {
  const rows = accountsOf([
    { vendor: 'claude', email: 'a@x.test', plan: 'max', current: true, login_failed: true },
    { vendor: 'claude', email: 'b@x.test', plan: 'max', current: false, login_failed: false },
    { vendor: 'claude', email: 'c@x.test', plan: 'max', current: false },
    { vendor: 'claude', email: 'd@x.test', plan: 'max', current: false, login_failed: 'true' },
  ])
  assert.deepEqual(rows.map(r => r.loginFailed === true), [true, false, false, false])
  assert.equal(loginFailed({ login_failed: true }), true)
  assert.equal(loginFailed(undefined), false)
})

test('login_incomplete 照舊標登入不完整（和登入失效各自獨立）', () => {
  const rows = accountsOf([
    { vendor: 'claude', email: 'a@x.test', plan: 'max', current: true, login_failed: true },
    { vendor: 'claude', email: 'b@x.test', plan: 'max', current: false, login_incomplete: true },
  ])
  assert.equal(rows[1].incomplete, true)
  assert.equal(rows[1].loginFailed, undefined)
  assert.equal(rows[0].incomplete, false)
})

test('只有 Claude 帳號會標登入失效（其他廠牌帶了也不理）', () => {
  const reports = { W: { loading: false, asnOnline: true, reportedAt: new Date(NOW).toISOString(), msg: '', list: [{ vendor: 'grok', email: 'g@x.test', current: true, login_failed: true }] } }
  const d = acctDeviceTree({ friends, nodeOrder: ['S', 'W'], selfNode: 'S', reports, now: NOW }).find(x => x.key === 'W')
  assert.equal(d.vendors.find(v => v.key === 'grok').accounts[0].loginFailed, undefined)
})

test('手機頁接線（#1592→#2111 ⑦）：設備頁的帳號改成一行＋狀態標籤，不再有獨立的紅色標籤與「使用中」交替格', () => {
  const html = read('ui', 'pages/m/m.html')
  assert.equal((html.match(/m-dv-failed/g) ?? []).length, 0, '設備頁沒有獨立的紅色「登入失效」標籤')
  assert.match(read('ui', 'themes/base/mobile.css'), /\.m-dv-failed\{[^}]*background:#b3261e[^}]*color:#fff/)
  assert.match(read('ui', 'pages/m/m.js'), /CURRENT_LABEL, CURRENT_FAILED_ARIA/)
})

test('手機頁樣式（#1592 → #2698）：卡片頂端的「使用中／登入失效」交替格拿掉了，登入失效改成標頭一個固定的標籤（不閃、不交替）', () => {
  const css = read('ui', 'themes/base/mobile.css'), card = read('ui', 'parts/account-card.css')
  assert.doesNotMatch(css, /\.m-dv-cur(?![\w-])|\.m-dv-cur-[ab]/, '交替格的樣式已拿掉')
  assert.doesNotMatch(css, /@keyframes m-dv-(?:cur|alt)/, '交替動畫也一併拿掉')
  const lost = card.match(/\.asn-acct-lost\{[^}]*\}/)?.[0] ?? ''
  assert.ok(lost.length > 30, '登入失效標籤有自己的樣式')
  assert.doesNotMatch(lost, /animation/, '標籤沒有動畫')
})
