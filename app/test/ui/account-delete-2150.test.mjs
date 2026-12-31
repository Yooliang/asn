import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { accountMenuItems, QUOTA_TEXT } from '../../ui/lib/account/quota-readers.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')

test('#2150 本機帳號庫裡的帳號：選單有危險色的刪除項；不在本機的沒有', () => {
  assert.deepEqual(accountMenuItems(false, true).map(i => [i.key, i.danger === true]),
    [['share', false], ['delete', true]])
  assert.deepEqual(accountMenuItems(true, true).map(i => i.key), ['share', 'unshare', 'delete'])
  assert.ok(!accountMenuItems(false).some(i => i.key === 'delete'))
  assert.ok(!accountMenuItems(true, false).some(i => i.key === 'delete'))
  assert.equal(QUOTA_TEXT.deleteAccount, '刪除這個帳號')
  assert.match(QUOTA_TEXT.deleteWarn, /只會從這台移除/)
  assert.match(QUOTA_TEXT.deleteWarn, /其他設備不受影響/)
})

test('#2150 刪除項只給本機帳號庫裡的 Claude 帳號，確認後走既有 acct-remove', () => {
  const panel = read('ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /accountMenuItems\(a\.shared, v\.key === 'claude' && \(st\.accounts\?\.list \|\| \[\]\)\.some\(x => x\.email === a\.account\), \(st\.accounts\?\.list \|\| \[\]\)\.some\(x => x\.email === a\.account && x\.current\) \? QUOTA_TEXT\.deleteCurrentWhy : ''\)/)
  assert.match(panel, /:disabled-why="st\.quotaReaders\.busy \? QUOTA_TEXT\.menuBusyWhy : ''"/)
  assert.match(panel, /key === 'delete'\) act\('acct-remove', a\.account\)/)
  assert.match(panel, /st\.accounts\?\.confirmDel === a\.account/)
  assert.match(panel, /act\('acct-remove', \{ email: a\.account, confirmed: true \}\)/)
  assert.match(panel, /act\('acct-remove-cancel'\)/)
  const list = read('ui/pages/list/list.js')
  assert.match(list, /case 'acct-remove-cancel': accounts\.cancelRemove\(\); break/)
})

test('#2150 安全性頁切換開關仍送布林值，不被刪除指令登記改壞', () => {
  const panel = read('ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /act\('acct-allow-switch', v\)/)
  assert.doesNotMatch(panel, /act\('acct-allow-switch', '/)
  const list = read('ui/pages/list/list.js')
  assert.match(list, /case 'acct-allow-switch': await accounts\.setAllowSwitch\(value === true\)/, '接收端只認布林 true，字串值不能把開關打開')
})

test('#2150 目前正在使用的帳號：刪除項變灰並寫原因；選單忙碌也寫原因', () => {
  const del = accountMenuItems(false, true, QUOTA_TEXT.deleteCurrentWhy).find(i => i.key === 'delete')
  assert.equal(del.disabled, true)
  assert.match(del.reason, /目前正在使用的帳號/)
  assert.match(del.reason, /先切換到其他帳號再刪除/)
  const ok = accountMenuItems(false, true).find(i => i.key === 'delete')
  assert.equal(ok.disabled, false)
  assert.equal(ok.reason, '')
  assert.match(QUOTA_TEXT.menuBusyWhy, /選單先不能開/)
  const kit = read('ui/lib/core/ui-kit.mjs')
  assert.match(kit, /:disabled="it\.disabled"/)
  assert.match(kit, /it\.disabled && it\.reason/)
  assert.match(kit, /disabled && disabledWhy/)
  assert.match(kit, /const pick = it => \{ if \(it\.disabled\) return;/, '變灰項目點了不觸發')
  assert.match(kit, /<small class="asn-why" v-if="disabled && disabledWhy">/, '⋯ 變灰原因要看得到，不只靠 title')
})
