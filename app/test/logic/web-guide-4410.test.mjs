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

test('#4410 網頁版使用說明：每次都要手機允許的動作齊全', () => {
  const s = doc()
  for (const k of ['遠端打字', '群組裡加 AI', '讓別人叫醒自己的 AI', '主持人確認', '8 碼核准'])
    assert.ok(s.includes(k), `缺 ${k}`)
  assert.match(s, /每次都要手機允許/)
})

test('#4410 網頁版使用說明：同一次登入問一次的動作齊全', () => {
  const s = doc()
  for (const k of ['看畫面', '建立邀請']) assert.ok(s.includes(k), `缺 ${k}`)
  assert.match(s, /同一次登入問一次/)
})

test('#4410 網頁版使用說明：沒有 Android 手機就做不了要手機允許的動作，沒有替代方式', () => {
  assert.match(doc(), /沒有 Android 手機/)
  assert.match(doc(), /目前沒有替代方式/)
})
