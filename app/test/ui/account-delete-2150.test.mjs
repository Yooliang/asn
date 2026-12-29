// #2150 帳號卡「⋯」選單加「刪除這個帳號」：領隊定範圍只刪這台的帳號庫，
// 原位確認寫明只會從這台移除；不在本機帳號庫的帳號與其他廠商卡不放刪除項。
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
  assert.match(panel, /accountMenuItems\(a\.shared, v\.key === 'claude' && \(st\.accounts\?\.list \|\| \[\]\)\.some\(x => x\.email === a\.account\)\)/)
  assert.match(panel, /key === 'delete'\) act\('acct-remove', a\.account\)/)
  assert.match(panel, /st\.accounts\?\.confirmDel === a\.account/)
  assert.match(panel, /act\('acct-remove', \{ email: a\.account, confirmed: true \}\)/)
  assert.match(panel, /act\('acct-remove-cancel'\)/)
  const list = read('ui/pages/list/list.js')
  assert.match(list, /case 'acct-remove-cancel': accounts\.cancelRemove\(\); break/)
})
