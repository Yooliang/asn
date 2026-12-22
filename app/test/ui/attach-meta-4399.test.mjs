import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ATTACH_TEXT, explain } from '../../ui/lib/web/web-attach.mjs'

test('#4399 照片帶拍攝資訊被後台退回：網頁版講白話，不露出代碼', () => {
  const said = explain(new Error('attach_commit HTTP 400 has_metadata'))
  assert.equal(said, ATTACH_TEXT.has_metadata)
  assert.match(said, /拍攝位置/)
  assert.doesNotMatch(said, /has_metadata/)
  assert.equal(explain(new Error('attach_commit HTTP 500 storage_unavailable')), ATTACH_TEXT.storage_unavailable)
})
