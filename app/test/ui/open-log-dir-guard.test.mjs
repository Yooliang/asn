import assert from 'node:assert/strict'
import test from 'node:test'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'

test('open_machine_log_dir：前端不能帶路徑參數', () => {
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /logViewApi\.openMachineLogDir\(\)/)
  assert.doesNotMatch(list, /openMachineLogDir\([^)]/)
})

test('open_machine_log_dir：Tauri 指令簽名沒有路徑參數', () => {
  const lib = srcModule('lib.rs')
  assert.match(lib, /fn open_machine_log_dir\(app: State<'_, App>\)/)
  assert.doesNotMatch(lib, /fn open_machine_log_dir\([^)]*path/i)
})
