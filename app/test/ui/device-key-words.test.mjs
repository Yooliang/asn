import test from 'node:test'
import assert from 'node:assert/strict'
import { KEY_TEXT } from '../../ui/lib/account/auth-words.mjs'
import { TEXT as KNOWN } from '../../ui/lib/device/known-peers.mjs'
import { DEVICE_TEXT } from '../../ui/lib/device/device-order.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'

test('授權被擋下時，叫人去的是設備詳情那顆真的有的按鈕', () => {
  for (const t of [KEY_TEXT.blocked, KEY_TEXT.changed]) {
    assert.ok(t.includes(`請到設定 → 設備，開那台的「${DEVICE_TEXT.detail}」按「${KNOWN.reaccept}」`), t)
    assert.doesNotMatch(t, /認得的電腦|忘記/)
  }
})

test('後台「設備金鑰變了」的通知寫死這三個名字，畫面改名時通知要一起改', () => {
  assert.equal(SETTING_CATS.find(c => c.key === 'devices').title, '設備')
  assert.equal(DEVICE_TEXT.detail, '詳情')
  assert.equal(KNOWN.reaccept, '重新認這台')
})
