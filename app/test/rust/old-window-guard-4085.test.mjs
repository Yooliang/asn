import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRustTestFile, rustProd } from '../helpers/hint-registry-scan.mjs'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src-tauri', 'src')
const OLD_WINDOW = /wezterm-gui|\bWEZ_GUI\b/
const ALLOWED = [
  'launch/old_window.rs',
  'launch/proc_tree.rs',
  'launch/term_restart_real.rs',
  'launch/wezterm/finder.rs',
  'launch/wezterm/startup.rs',
]

function productFiles(dir = SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'tests' ? [] : productFiles(full)
    return e.name.endsWith('.rs') && !isRustTestFile(e.name) ? [full] : []
  })
}

const named = () => productFiles()
  .filter(f => OLD_WINDOW.test(rustProd(fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'))))
  .map(f => path.relative(SRC, f).replaceAll('\\', '/'))
  .sort()

test('#4085 舊視窗的視窗程式只在相容模組裡認：別的正式程式不准再寫它的名字', () => {
  assert.deepEqual(named().filter(f => !ALLOWED.includes(f)), [], '認舊視窗走 launch/old_window.rs，不要在別處再寫一次')
})

test('#4085 放行清單不留空項：列著的檔都還真的提到它', () => {
  assert.deepEqual(ALLOWED.filter(f => !named().includes(f)), [], '已經不提的檔要從放行清單拿掉')
})
