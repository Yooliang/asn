import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const cellsOf = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
const lastNumAfter = (text, key) => {
  const m = text.match(new RegExp(`${key}(?:基準)?\\s*(\\d[\\d,]*)(?:\\s*→\\s*(\\d[\\d,]*))?`))
  return m ? Number((m[2] ?? m[1]).replace(/,/g, '')) : null
}

const wezterm = read('docs/design/WEZTERM.md')
const retiring = read('docs/退場清單.md')

test('#4088 WEZTERM 設計文件開頭有 #3110 現況註記：只留終端服務、不附視窗程式、舊視窗相容看 #4276', () => {
  const lines = wezterm.split('\n')
  const at = lines.findIndex(l => l.trim() === '## 〇、先講現況（跟直覺不一樣的地方）')
  assert.ok(at > 0, 'WEZTERM.md 要有第〇節標題「## 〇、先講現況（跟直覺不一樣的地方）」，開頭註記在它之前')
  const head = lines.slice(0, at).join('\n')
  for (const s of ['#3110', '只留終端服務', '不附 `wezterm-gui.exe`', '`libEGL.dll`', '`libGLESv2.dll`', '`wezterm.exe`', '`wezterm-mux-server.exe`', '#4276', '#4084', 'old_window.rs', '退場清單', '集中的相容碼在', '其餘散在各檔的相容碼看 #4276', '第〇節', '跟現在的行為矛盾', '沒有逐節標明的章節不要當現行行為', '未標記者不代表仍是現行']) {
    assert.ok(head.includes(s), `WEZTERM.md 開頭（第〇節之前）要有「${s}」`)
  }
  assert.ok(!head.includes('仍是現行設計'), 'WEZTERM.md 開頭不要暗示未逐節標明的章節皆是現行設計')
})

test('#4088 WEZTERM 第一節與第十二節標明是歷史設計、已被 #3110 取代', () => {
  const lines = wezterm.split('\n')
  for (const heading of ['## 一、開視窗的每條路改走 WezTerm', '## 十二、開關：ASN_TERM_WEZTERM 與 ASN_TERM_MUX（#611）']) {
    const at = lines.findIndex(l => l.trim() === heading)
    assert.ok(at >= 0, `找不到標題「${heading}」`)
    const near = lines.slice(at + 1, at + 5).join('\n')
    assert.ok(near.includes('歷史設計') && near.includes('已被 #3110 取代'), `「${heading}」下面要標明歷史設計、已被 #3110 取代，實際是：\n${near}`)
    assert.ok(near.includes('集中的在 `old_window.rs`') && near.includes('其餘散在各檔'), `「${heading}」下面相容碼要寫集中的在 old_window.rs、其餘散在各檔，實際是：\n${near}`)
  }
})

test('#4088 退場清單登記 #3110 舊視窗相容碼：old_window.rs 一列、刪除條件連 #4276、基準只准變小', () => {
  const row = retiring.split('\n').find(l => l.startsWith('| `app/src-tauri/src/launch/old_window.rs` |'))
  assert.ok(row, '退場清單「退場中」表要有 old_window.rs 那一列')
  for (const s of ['#3110', '#4276', '`app/src-tauri/src/launch/term/`', '新開的夥伴不再開舊視窗', '只登記這支集中的相容碼', '散在各檔的其餘相容碼清單在 #4276']) {
    assert.ok(row.includes(s), `old_window.rs 那一列要有「${s}」：\n${row}`)
  }
  const cells = cellsOf(row)
  assert.equal(cells.length, 7, `old_window.rs 那一列要七欄：\n${row}`)
  const baseFiles = Number(cells[5])
  const baseLines = Number(cells[6])
  assert.ok(Number.isInteger(baseFiles) && Number.isInteger(baseLines), `old_window.rs 基準檔數、基準行數要填整數：\n${row}`)
  const actualLines = (read('app/src-tauri/src/launch/old_window.rs').match(/\n/g) || []).length
  assert.ok(1 <= baseFiles, `old_window.rs 實際 1 個檔，不可超過基準檔數 ${baseFiles}（實際低於基準允許，基準只准變小）`)
  assert.ok(actualLines <= baseLines, `old_window.rs 實際 ${actualLines} 行，不可超過基準行數 ${baseLines}（實際低於基準允許，基準只准變小）`)
  const logs = retiring.split('\n')
    .filter(l => l.trim().startsWith('|'))
    .map(cellsOf)
    .filter(c => c.length === 5 && c[1] === '`app/src-tauri/src/launch/old_window.rs`')
  assert.ok(logs.some(c => c[2].includes('建立基準')), '基準調整紀錄要有 old_window.rs 建立基準那一列')
  assert.ok(logs.length > 0, '基準調整紀錄要有 old_window.rs 的紀錄')
  for (const [key, base] of [['檔數', baseFiles], ['行數', baseLines]]) {
    const logged = logs.map(c => lastNumAfter(c[2], key)).filter(n => n !== null).at(-1)
    assert.equal(logged, base, `「退場中」表基準${key}要跟基準調整紀錄最後一筆寫的${key}一致（完整數字比對，53 不可誤判 530）`)
  }
})

test('#4088 唯一出口「對終端服務下指令」那一列的例外句照現況：視窗程式只在找得到時才開、安裝檔不附，不留舊例外句', () => {
  const row = read('docs/唯一出口.md').split('\n').find(l => l.startsWith('| 對終端服務下指令'))
  assert.ok(row, '唯一出口要有「對終端服務下指令」那一列')
  assert.ok(!row.includes('開自帶終端的視窗用 `spawn_clean` 起 wezterm-gui'), `那一列還有舊例外句：\n${row}`)
  for (const s of ['不是 cli 指令，不經這裡', 'ASN_WEZTERM_DIR', '找得到 wezterm-gui 才會', 'launch/term/open.rs', 'Windows 安裝檔不附', '不是常態路徑']) {
    assert.ok(row.includes(s), `那一列要有「${s}」：\n${row}`)
  }
  assert.ok(!row.includes('已拿掉'), '不要寫成已拿掉')
})
