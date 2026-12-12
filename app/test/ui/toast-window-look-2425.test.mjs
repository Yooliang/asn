import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { TOAST_MS } from '../../ui/lib/core/ui-kit.mjs'

const read = p => fs.readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

test('#2425 P2 右下角小視窗：外觀用結果提示的深底與左色條，不再有舊的視窗外框與標題列', () => {
  const html = read('../../ui/pages/toast/toast.html')
  const css = read('../../ui/parts/style-shell.css')
  assert.match(html, /class="nt-card"/)
  assert.doesNotMatch(html, /class="toast"|toast-body|titlebar/)
  assert.match(html, /themes\/base\/kit\.css/)
  const rule = css.match(/\.nt-card\{[^}]*\}/)?.[0] ?? ''
  for (const token of ['--kit-toast-bg', '--kit-toast-fg', '--kit-ok', '--shadow-pop', '--radius-1']) assert.ok(rule.includes(token), token)
  assert.doesNotMatch(css, /\.toast\{|\.toast-body/)
})

test('#2425 P2 右下角小視窗：停留秒數與結果提示成功時相同', () => {
  const rs = read('../../src-tauri/src/shell/wins.rs')
  const ms = Number(rs.match(/const TOAST_MS: u64 = (\d+);/)?.[1])
  assert.equal(ms, TOAST_MS.ok)
})
