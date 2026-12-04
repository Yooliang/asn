// 夥伴卡住時跳提示：設定頁開關的接線（todo-next-162、#853）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('設定頁有開關，改了會送到後端；後端沒回報時當作開', () => {
  const panel = read('ui/lib/settings/settings-panel.mjs'), list = jsSource('ui/pages/list/list.js')
  assert.ok(SETTING_OPS.includes('bridge-screen-watch'))
  assert.match(list, /case 'bridge-screen-watch': await setBridgeScreenWatch\(value === true\)/)
  assert.match(list, /bridgeApi\.setScreenWatch\(on\)/)
  assert.match(fs.readFileSync(new URL('../../ui/lib/core/tauri.mjs', import.meta.url), 'utf8'), /setScreenWatch: on => invoke\('bridge_set_screen_watch', \{ on \}\)/)
  assert.match(list, /screenWatch: s\.screen_watch !== false/, '預設開：舊後端沒有這個欄位也顯示開著')
})

test('Rust 接線：命令有註冊、改設定馬上生效、啟動時先讀設定再開背景工作', () => {
  const lib = srcModule('lib.rs')
  assert.match(lib, /bridge_set_auto_resume, bridge_set_screen_watch,/)
  assert.match(lib, /m\.set_screen_watch\(on\)\?;\n\s+launch::term::screen_watch_set_user_off\(!on\);/)
  const init = lib.indexOf('screen_watch_set_user_off(bridge::read_settings(&data_dir).screen_watch_off)')
  assert.ok(init > 0 && init < lib.indexOf('start_screen_watch(terms.clone()'), '要先讀設定')
})
