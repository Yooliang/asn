// #6316 合併模式列表寬度可拖動：夾值邏輯、CSS 變數、LINE 外觀共用同一變數、本機偏好登記。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIST_PANE_W, LIST_PANE_MIN_W, LIST_PANE_MAX_W, CHAT_MIN_W, clampListPaneW, normalizeListPaneW } from '../../ui/lib/roster/merge.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')
const read = f => fs.readFileSync(path.join(UI, f), 'utf8')

test('#6316 寬度夾在 260～480、預設 300、壞值回預設', () => {
  assert.equal(LIST_PANE_W, 300); assert.equal(LIST_PANE_MIN_W, 260); assert.equal(LIST_PANE_MAX_W, 480)
  assert.equal(clampListPaneW(100), 260)
  assert.equal(clampListPaneW(999), 480)
  assert.equal(clampListPaneW(350.4), 350)
  for (const v of [undefined, null, NaN, 'x']) assert.equal(normalizeListPaneW(v), 300, String(v))
  assert.equal(normalizeListPaneW('420'), 420)
})

test('#6316 右側對話不窄於 360：視窗窄時最大值自動縮小', () => {
  assert.equal(CHAT_MIN_W, 360)
  assert.equal(clampListPaneW(480, 800), 800 - 360 - 6)
  assert.equal(clampListPaneW(480, 1200), 480)
  assert.equal(clampListPaneW(480, 500), 260)
})

test('#6316 CSS：兩外觀共用 --list-pane-w、拖動條只在寬版合併模式出現', () => {
  const shell = read('parts/style-shell.css')
  assert.match(shell, /\.shell\.merged > \.list-pane\{flex:none;width:var\(--list-pane-w,300px\)\}/)
  assert.match(shell, /\.list-pane-drag\{display:none;[^}]*cursor:col-resize/)
  assert.match(shell, /\.shell\.merged:not\(\.only-list\):not\(\.only-chat\):not\(\.narrow-frame\) > \.list-pane-drag\{display:block\}/)
  const line = read('themes/line/line.css')
  assert.match(line, /\.shell\.merged > \.list-pane\{width:var\(--list-pane-w,300px\)\}/)
  assert.doesNotMatch(line, /clamp\(300px,calc\(100vw - 220px\),360px\)/)
})

test('#6316 寬度存本機偏好且鍵已登記', () => {
  assert.ok(LOCAL_KEYS.includes('asnListPaneW'))
  const drag = read('lib/roster/list-pane-drag.mjs')
  assert.match(drag, /getLocal\(LIST_PANE_W_KEY/)
  assert.match(drag, /setLocal\(LIST_PANE_W_KEY/)
  assert.match(drag, /dblclick/)
  assert.match(drag, /ArrowLeft/)
  assert.match(read('pages/list/list.js'), /installListPaneDrag\(document\)/)
})
