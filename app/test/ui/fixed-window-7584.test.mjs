import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RS = fileURLToPath(new URL('../../src-tauri/src/', import.meta.url))
const rustFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? rustFiles(path.join(dir, e.name)) : e.name.endsWith('.rs') ? [path.join(dir, e.name)] : []))

test('固定大小的小視窗都走 fixed：Linux 上「不能改大小」會讓視窗變成 200 高', () => {
  const alone = rustFiles(RS).filter(f => /\.resizable\(false\)/.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative(RS, f).replaceAll('\\', '/'))
  assert.deepEqual(alone, ['media/shot.rs'], '截圖那扇開好後才設成整個螢幕大小，只有 Windows 有')
  const wins = fs.readFileSync(path.join(RS, 'shell/wins.rs'), 'utf8')
  assert.match(wins, /fixed\([^\n]*, k, \(PROG_W, PROG_H\)\)/)
  assert.match(wins, /fixed\([^\n]*, k, \(TOAST_W, TOAST_H\)\)/)
  assert.match(fs.readFileSync(path.join(RS, 'askpass/dialog.rs'), 'utf8'), /crate::wins::fixed\(ask, k, \(460\.0, 400\.0\)\)/)
})

test('fixed：Linux 改用最小、最大都一樣來固定，其他平台照舊鎖住', () => {
  const src = fs.readFileSync(path.join(RS, 'shell/wins/fixed.rs'), 'utf8')
  assert.match(src, /const LOCK_SHRINKS: bool = cfg!\(target_os = "linux"\);/)
  assert.match(src, /inner_size\(w, h\)\.resizable\(LOCK_SHRINKS\)/)
  assert.match(src, /if LOCK_SHRINKS \{ b\.min_inner_size\(w, h\)\.max_inner_size\(w, h\) \} else \{ b \}/)
})

test('固定大小的小視窗跟著介面大小：外框和內容一起放大（#7911）', () => {
  const src = fs.readFileSync(path.join(RS, 'shell/wins/fixed.rs'), 'utf8')
  assert.match(src, /let \(w, h\) = \(w \* k, h \* k\);/)
  for (const [f, n] of [['shell/wins.rs', 2], ['askpass/dialog.rs', 1]]) {
    const s = fs.readFileSync(path.join(RS, f), 'utf8')
    assert.equal(s.match(/let k = (crate::wins::)?ui_scale_cmds::current\(/g)?.length, n, f)
    assert.equal(s.match(/fill_fixed\(&\w+, k\);/g)?.length, n, f)
  }
})
