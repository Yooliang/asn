import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

test('一般模式的名單上傳：roster_upload.rs 傳入 active: Some(&self.active)', () => {
  const src = read('../../src-tauri/src/bridge/core/roster_upload.rs')
  assert.ok(src.includes('assemble_roster_body('), '要走共用組法')
  assert.ok(src.includes('active: Some(&self.active),'), '一般模式要把活動時間交給共用組法')
})

test('收件匣模式的名單上傳：inbox_mode.rs 不送活動時間', () => {
  const src = read('../../src-tauri/src/inbox_mode.rs')
  assert.ok(src.includes('assemble_roster_body('))
  assert.ok(src.includes('active: None,'))
})
