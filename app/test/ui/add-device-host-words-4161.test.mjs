import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ADD_TEXT, createAddDevice } from '../../ui/lib/account/add-device.mjs'
import { catByKey } from '../../ui/lib/settings/settings-cats.mjs'

test('#4161 主機印的「在哪裡輸入」和畫面上的分類、按鈕同字，照著按得到輸入 8 碼那一頁', () => {
  const rs = fs.readFileSync(new URL('../../src-tauri/src/device/device_login.rs', import.meta.url), 'utf8')
  const where = rs.match(/ENTER_CODE_WHERE: &str = "([^"]+)"/)[1]
  assert.equal(where, `輸入的地方：打開「設定 → ${catByKey('devices').title}」，按「${ADD_TEXT.buttons.host}」，再按「${ADD_TEXT.next}」。`)
  const add = createAddDevice({ api: {}, reactive: o => o, status: async () => ({ signed_in: true, email: 'a@b.c' }) })
  add.start('host')
  assert.equal(add.state.page, 'host')
  add.toCode()
  assert.equal(add.state.page, 'code')
})

test('#9240 雲端代理印的「在哪裡輸入」和畫面上的分類、按鈕同字，照著按得到輸入 8 碼那一頁', () => {
  const words = JSON.parse(fs.readFileSync(new URL('../../../shared/i18n/zh-Hant.json', import.meta.url), 'utf8'))
  assert.equal(words['headless.cloud_code_where'], `輸入的地方：打開「設定 → ${catByKey('devices').title}」，按「${ADD_TEXT.buttons.agent}」，再按「${ADD_TEXT.next}」。`)
  const add = createAddDevice({ api: {}, reactive: o => o, status: async () => ({ signed_in: true, email: 'a@b.c' }) })
  add.start('agent')
  assert.equal(add.state.page, 'agent')
  add.toCode()
  assert.equal(add.state.page, 'code')
})
