import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const doc = () => fs.readFileSync(path.join(root, 'docs/網頁版使用說明.md'), 'utf8')

test('#4410 網頁版使用說明：沒開網頁時收到的信，下次打開從歷史補回', () => {
  assert.match(doc(), /下次打開網頁時[^。]*歷史補回/)
  assert.match(doc(), /不是即時收到/)
})

test('#4410 網頁版使用說明：網頁沒有推播，瀏覽器通知只在分頁開著時才有', () => {
  assert.match(doc(), /網頁沒有推播/)
  assert.match(doc(), /瀏覽器通知只在分頁開著時才有/)
})

test('#4397 網頁版使用說明：丁版不用先在手機上允許，只有 8 碼核准網頁不能做', () => {
  const s = doc()
  assert.match(s, /不用先在手機上[^。]*允許/)
  assert.match(s, /8 碼核准[^。]*網頁不能做/)
  for (const k of ['每次都要手機允許', '同一次登入問一次', '沒有 Android 手機']) assert.ok(!s.includes(k), `丁版已經沒有手機允許，不該再寫「${k}」`)
})

test('#4397 網頁版使用說明：閒置登出的選項與預設、總時長 14 天、設備頁可以登出網頁', () => {
  const s = doc()
  assert.match(s, /1 小時、4 小時、12 小時、1 天、3 天或 7 天，預設 4 小時/)
  assert.match(s, /網頁上不能改這個設定/)
  assert.match(s, /登入滿 14 天一定會登出/)
  assert.match(s, /設備頁看得到[^。]*網頁登入[^。]*全部登出/)
})
