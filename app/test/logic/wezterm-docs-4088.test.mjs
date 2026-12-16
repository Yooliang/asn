import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

const wezterm = read('docs/design/WEZTERM.md')
const retiring = read('docs/退場清單.md')

test('#4088 WEZTERM 設計文件開頭有 #3110 現況註記：只留終端服務、不附視窗程式、舊視窗相容看 #4276', () => {
  const head = wezterm.split('## 〇、')[0]
  for (const s of ['#3110', '只留終端服務', '不附 `wezterm-gui.exe`', '#4276', '#4084', 'old_window.rs', '退場清單']) {
    assert.ok(head.includes(s), `WEZTERM.md 開頭（第〇節之前）要有「${s}」`)
  }
})

test('#4088 WEZTERM 第一節與第十二節標明是歷史設計、已被 #3110 取代', () => {
  const lines = wezterm.split('\n')
  for (const heading of ['## 一、開視窗的每條路改走 WezTerm', '## 十二、開關：ASN_TERM_WEZTERM 與 ASN_TERM_MUX（#611）']) {
    const at = lines.findIndex(l => l.trim() === heading)
    assert.ok(at >= 0, `找不到標題「${heading}」`)
    const near = lines.slice(at + 1, at + 5).join('\n')
    assert.ok(near.includes('歷史設計') && near.includes('已被 #3110 取代'), `「${heading}」下面要標明歷史設計、已被 #3110 取代，實際是：\n${near}`)
  }
})

test('#4088 退場清單登記 #3110 舊視窗相容碼：old_window.rs 一列、刪除條件連 #4276、基準紀錄有建立基準', () => {
  const row = retiring.split('\n').find(l => l.startsWith('| `app/src-tauri/src/launch/old_window.rs` |'))
  assert.ok(row, '退場清單「退場中」表要有 old_window.rs 那一列')
  for (const s of ['#3110', '#4276', '`app/src-tauri/src/launch/term/`']) {
    assert.ok(row.includes(s), `old_window.rs 那一列要有「${s}」：\n${row}`)
  }
  const cells = row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
  assert.equal(cells.length, 7, `old_window.rs 那一列要七欄：\n${row}`)
  const actual = read('app/src-tauri/src/launch/old_window.rs')
  assert.equal(Number(cells[5]), 1, '基準檔數要是 1')
  assert.equal(Number(cells[6]), (actual.match(/\n/g) || []).length, '基準行數要等於 old_window.rs 實際換行數')
  const log = retiring.split('\n').find(l => l.startsWith('| 2026-') && l.includes('`app/src-tauri/src/launch/old_window.rs`') && l.includes('建立基準'))
  assert.ok(log, '基準調整紀錄要有 old_window.rs 建立基準那一列')
  assert.ok(log.includes('檔數 1') && log.includes(`行數 ${cells[6]}`), `建立基準那一列的數字要跟「退場中」表一致：\n${log}`)
})
