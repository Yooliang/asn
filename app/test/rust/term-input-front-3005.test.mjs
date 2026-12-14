// 終端打字要看「視窗是不是在最前面」，不是看鍵盤焦點（asn#3005）：Windows 上焦點在裡面的網頁，
// is_focused() 一直回否，打的字全被擋。要真的視窗才跑得起來，所以讀原始碼守呼叫點；代碼比對的純函式在 Rust 裡另有測試。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src')
const code = rel => fs.readFileSync(path.join(SRC, rel), 'utf8').split(/\r?\n/).filter(l => !l.trim().startsWith('//')).join('\n')
const rustFiles = fs.readdirSync(SRC, { recursive: true }).map(f => String(f).replaceAll('\\', '/')).filter(f => f.endsWith('.rs'))
const body = (file, name) => {
  const text = code(file)
  const start = text.indexOf(`fn ${name}(`)
  assert.ok(start >= 0, `找得到 ${name}`)
  return text.slice(start, text.indexOf('\n}', start))
}

test('打字的兩個指令：不在最前面就不送，判斷走 window_in_front', () => {
  for (const [file, name] of [['lib/term_view_cmds.rs', 'term_view_input'], ['lib/view_poller.rs', 'term_view_remote_input']]) {
    assert.match(body(file, name), /if !crate::window_front::window_in_front\(&window\) \{\s*return Err\("視窗不在前景，不送"/, name)
  }
})

test('抓圖還焦點走同一支；別處不准直接用 is_focused', () => {
  assert.match(body('media/shot.rs', 'hide_all'), /focused: crate::window_front::window_in_front\(&w\)/)
  assert.deepEqual(rustFiles.filter(f => f !== 'lib/window_front.rs' && code(f).includes('.is_focused(')), [])
})

test('Windows 比對系統最前面的視窗，自己的代碼取不到就當不在前面', () => {
  const text = body('lib/window_front.rs', 'window_in_front')
  assert.match(text, /GetForegroundWindow\(\)/)
  assert.match(text, /same_front\(window\.hwnd\(\)\.ok\(\)\.map\(/)
})
