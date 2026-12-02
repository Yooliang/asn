import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { srcModule } from './helpers/rs-module.mjs'; import { jsSource } from './helpers/js-module.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

test('open_machine_log_dir：前端不能帶路徑參數', () => {
  const list = jsSource('ui/list.js')
  const ex = fs.readFileSync(path.join(root, 'ui/lib/tauri.mjs'), 'utf8')   // 指令名在出口
  assert.match(list, /logViewApi\.openMachineLogDir\(\)/)
  assert.doesNotMatch(list, /openMachineLogDir\([^)]/)
  assert.match(ex, /call\('open_machine_log_dir'\)/)
  assert.doesNotMatch(ex, /call\(\s*['"]open_machine_log_dir['"]\s*,/)
})

test('open_machine_log_dir：Tauri 指令簽名沒有路徑參數', () => {
  const lib = srcModule('lib.rs')
  assert.match(lib, /fn open_machine_log_dir\(app: State<'_, App>\)/)
  assert.doesNotMatch(lib, /fn open_machine_log_dir\([^)]*path/i)
})
