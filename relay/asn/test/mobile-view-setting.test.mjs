// 設定頁「允許移動設備查看終端」（預設開；關掉後手機不能看這台）的畫面接線與守門
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { srcModule } from './helpers/rs-module.mjs'; import { jsSource } from './helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const panel = read('../ui/lib/settings-panel.mjs'), list = jsSource('ui/list.js'), mod = srcModule('bridge/mod.rs'), lib = srcModule('lib.rs')

test('設定頁：有開關和一句寫給使用者的說明，沒有內部名詞', () => {
  assert.match(panel, /act\('bridge-mobile-view', \$event\.target\.checked\)/)
  assert.match(panel, /<span>允許移動設備查看終端<\/span>/)
  assert.match(panel, /關掉後，手機就不能看這台電腦上夥伴的終端/)
  assert.match(panel, /'bridge-mobile-view'/, '動作清單有登記')
})

test('接線：預設開（舊後端沒有欄位也顯示開著）、開關呼叫 Rust 指令', () => {
  assert.match(list, /mobileView: true/)
  assert.match(list, /mobileView: s\.mobile_view !== false/)
  assert.match(list, /case 'bridge-mobile-view': await setBridgeMobileView\(value === true\)/)
  assert.match(list, /bridgeApi\.setMobileView\(on\)/)
  assert.match(fs.readFileSync(new URL('../ui/lib/tauri.mjs', import.meta.url), 'utf8'), /setMobileView: on => invoke\('bridge_set_mobile_view', \{ on \}\)/)
  assert.match(list, /mobileView: bridge\.mobileView/, '傳給設定面板')
})

test('Rust：存在 bridge.json 的 mobile_view_off（預設開）；指令有登記', () => {
  assert.match(mod, /mobile_view: !s\.mobile_view_off/)
  assert.match(mod, /mobile_view_off: d\.mobile_view_off/)
  assert.match(read('../src-tauri/src/settings/docs.rs'), /deserialize_with = "lenient"\)\]\s*pub mobile_view_off: bool/, '逐欄容錯與預設（缺欄位＝開）在 BridgeDoc')
  assert.match(lib, /fn bridge_set_mobile_view\(/)
  assert.match(lib, /bridge_set_perm_phone, bridge_set_mobile_view,/)
})

test('守門：進行中的觀看每次都用 view_allowed 重讀本機設定（含移動設備）', () => {
  assert.match(lib, /let st = bridge::read_settings\(&self\.data_dir\);\s*st\.view_allowed\(self\.mobile\)/)
  assert.match(lib, /accept_request_with\(&row, &me_node, &known, &key, now_s, allow_mobile, allow_input\)/)
  assert.match(lib, /Refused::MobileOff\) => \{\s*rej = "mobile_off";\s*Err\(view_stream::MOBILE_OFF/)
})
