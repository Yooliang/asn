import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'
import { normalizeView } from '../../ui/lib/device/known-peers.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const panel = read('../../ui/lib/settings/settings-panel.mjs'), list = jsSource('ui/pages/list/list.js'), bridgeRs = srcModule('bridge/mod.rs'), lib = srcModule('lib.rs') + read('../../src-tauri/src/view/live_port.rs'), poll = read('../../src-tauri/src/view/view_poll.rs')

test('#3888 設定頁沒有遠端打字開關，連得過去就能打字', () => {
  assert.ok(!SETTING_OPS.includes('bridge-remote-input'))
  assert.ok(!panel.includes('允許遠端在這台打字'))
  assert.ok(!list.includes('bridge-remote-input'))
  assert.ok(!list.includes('setBridgeRemoteInput'))
  assert.ok(!read('../../ui/lib/core/tauri.mjs').includes('bridge_set_remote_input'))
})

test('設定頁：舊的「這台要在這裡打字時，不用每次問我」整段拿掉', () => {
  assert.deepEqual(normalizeView({ peers: [{ node: 'a', name: 'A', input_no_ask: true, input_confirmed: true }] }).peers.map(p => Object.keys(p).filter(k => /input/i.test(k))), [[]], '舊資料裡的欄位直接忽略')
})

test('#3888 舊版那台回 input_off，發起端照樣顯示白話', () => {
  const rs = read('../../src-tauri/src/view/view_remote.rs')
  const text = rs.match(/"input_off" => "([^"]*)"/)?.[1]
  assert.equal(text, '那台的版本還關著遠端打字，請先更新那台的 ASN，再重新開始')
})

test('#3888 Rust 沒有打字開關欄位與指令，舊存檔欄位下次寫入移除', () => {
  assert.ok(!bridgeRs.includes('remote_input_off'))
  assert.ok(!bridgeRs.includes('input_allowed'))
  assert.ok(!lib.includes('bridge_set_remote_input'))
  assert.ok(!lib.includes('set_remote_input'))
  assert.match(read('../../src-tauri/src/settings/docs.rs'), /self\.extra\.remove\("remote_input_off"\)/)
})

test('#3888 守門：打字請求不看另外的開關，進行中的打字只看能不能連過去', () => {
  assert.ok(!rustProd(poll).includes('input_allowed'))
  assert.ok(!rustProd(poll).includes('Refused::InputOff'))
  assert.match(lib, /st\.view_allowed\(self\.mobile\)/)
  assert.ok(!lib.includes('input_allowed'))
})
