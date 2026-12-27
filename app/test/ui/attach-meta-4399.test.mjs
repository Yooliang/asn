import { test } from 'node:test'
import assert from 'node:assert/strict'
import { friendlyPhotoError } from '../../ui/lib/photo/photo.mjs'
import { ATTACH_TEXT, explain } from '../../ui/lib/web/web-attach.mjs'

test('#4399 照片帶拍攝資訊被後台退回：網頁版講白話，不露出代碼', () => {
  const said = explain(new Error('attach_commit HTTP 400 has_metadata'))
  assert.equal(said, ATTACH_TEXT.has_metadata)
  assert.match(said, /拍攝位置/)
  assert.doesNotMatch(said, /has_metadata/)
  assert.equal(explain(new Error('attach_commit HTTP 500 storage_unavailable')), ATTACH_TEXT.storage_unavailable)
})

test('#7646 空間滿了：傳檔案也會遇到，網頁版和畫面都寫附件空間，不只說照片', () => {
  const raw = 'attach_init HTTP 413 quota_exceeded', want = '這台設備的附件空間滿了（保存 30 天後自動清掉），晚點再傳'
  assert.equal(explain(new Error(raw)), want)
  assert.equal(friendlyPhotoError(raw), `${want}。`)
  assert.equal(friendlyPhotoError(want), want)
})
