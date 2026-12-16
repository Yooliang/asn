import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = f => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#2425 讀不到目前帳號時，列表頁組給設定面板的資料帶 currentErr，不被畫成沒登入', () => {
  assert.match(read('ui/pages/list/list.js'), /current: accounts\.state\.current, currentErr: accounts\.state\.currentErr,/)
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /v-else-if="st\.accounts\.currentErr"/)
})
