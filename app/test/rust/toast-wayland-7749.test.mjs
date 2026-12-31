import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fnCode } from '../helpers/rust-guard.mjs'

const read = p => fs.readFileSync(new URL(`../../src-tauri/src/${p}`, import.meta.url), 'utf8')

test('Wayland 桌面不開提示視窗，改送桌面通知（#7749）', () => {
  const b = fnCode(read('shell/wins.rs'), 'pub async fn show_toast')
  assert.match(b.slice(0, b.indexOf('WebviewWindowBuilder::new')), /if desk_note::in_use\(\) \{[^}]*\}\);\s*return desk_note::show\(/)
  assert.match(read('lib/setup.rs'), /wins::init_notes\(&handle\);/)
})
