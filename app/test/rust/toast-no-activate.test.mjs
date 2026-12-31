import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fnCode } from '../helpers/rust-guard.mjs'
import fs from 'node:fs'

const src = fs.readFileSync(new URL('../../src-tauri/src/shell/wins.rs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NON_WINDOWS_SHOW = /if !cfg!\(windows\) \{\s*let _ = w\.show\(\);\s*\}/

function assertShownAtBuild(s) {
  const b = s.slice(s.indexOf('WebviewWindowBuilder::new'))
  assert.ok(b.includes('.focused(false)') && b.includes('.visible(cfg!(windows))'))
  assert.ok(b.includes('builder.position('), '建窗時就要給位置，否則會先在預設位置閃一下')
  assert.ok(NON_WINDOWS_SHOW.test(b), '其他平台要自己 show')
  assert.ok(!/\.show\(\)/.test(b.replace(NON_WINDOWS_SHOW, '')), 'Windows 建完窗不能再 show()')
}

test('提示視窗在建窗時顯示，建完不再 show', () => {
  assertShownAtBuild(fnCode(src, 'pub async fn show_toast'))
})

test('進度小窗新開時在建窗時顯示；只有沿用舊窗才 show', () => {
  assertShownAtBuild(fnCode(src, 'pub fn open_setup_progress'))
})
