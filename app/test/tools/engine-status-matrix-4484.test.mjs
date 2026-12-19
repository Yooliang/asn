import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const cellsOf = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())

const ENGINES = ['Claude', 'Codex', 'Grok', 'Pi', 'ACP', 'Muse']
const SIGNALS = ['名單來源', '忙／閒來源', '等使用者來源', '進度與停滯訊號', '可執行操作與可靠度', '專用模組位置']

function matrixRows() {
  const lines = read('docs/design/ENGINE-STATUS-MATRIX-4484.md').split('\n')
  const headAt = lines.findIndex(l => l.startsWith('| 引擎 |') && SIGNALS.every(s => l.includes(s)))
  assert.ok(headAt >= 0, '矩陣表頭要有引擎與五類訊號加專用模組位置')
  const rows = []
  for (let i = headAt + 2; i < lines.length && lines[i].startsWith('|'); i++) rows.push(cellsOf(lines[i]))
  return rows
}

test('#4484 矩陣六個引擎各一列、五類訊號每格都有字', () => {
  const rows = matrixRows()
  assert.equal(rows.length, ENGINES.length, `矩陣要有 ${ENGINES.length} 列，實際 ${rows.length}`)
  for (const engine of ENGINES) {
    const row = rows.find(r => r[0].startsWith(engine))
    assert.ok(row, `矩陣缺 ${engine} 那一列`)
    assert.equal(row.length, SIGNALS.length + 1, `${engine} 那一列欄數不對：${row.length}`)
    row.forEach((cell, i) => assert.ok(cell.length > 0, `${engine} 的第 ${i} 格是空的`))
  }
})

test('#4484 每個引擎都標保留專用轉接或採用共用契約並寫理由', () => {
  const lines = read('docs/design/ENGINE-STATUS-MATRIX-4484.md').split('\n')
  for (const engine of ENGINES) {
    const row = lines.filter(l => l.startsWith('|')).map(cellsOf)
      .find(c => c[0].startsWith(engine) && (c[1]?.includes('保留專用轉接') || c[1]?.includes('採用共用契約')))
    assert.ok(row, `${engine} 沒標保留專用轉接或採用共用契約`)
    assert.ok(row[2] && row[2].length > 10, `${engine} 的建議沒寫理由`)
  }
})

test('#4484 沒有可靠來源的格子明寫、不拿忙碌充數', () => {
  const rows = matrixRows()
  for (const engine of ['Codex', 'Pi', 'Muse']) {
    const row = rows.find(r => r[0].startsWith(engine))
    assert.ok(row[3].includes('無'), `${engine} 的等使用者來源要明寫無可靠來源，實際：${row[3]}`)
  }
})

test('#4484 矩陣登記在 BRIDGE-ENGINES 連結裡', () => {
  assert.ok(read('docs/design/BRIDGE-ENGINES.md').includes('ENGINE-STATUS-MATRIX-4484.md'), 'BRIDGE-ENGINES.md 要連到矩陣文件')
})

test('#4484 launch 終端畫面訊號三列都有盤、結論不寫只有兩條', () => {
  const rows = matrixRows()
  const cell = (engine, i) => rows.find(r => r[0].startsWith(engine))[i]
  assert.ok(cell('Claude', 3).includes('screen_catalog.rs') && cell('Claude', 3).includes('apply_screen_codes'), 'Claude 等使用者要盤 launch 卡住畫面清單')
  assert.ok(cell('Grok', 2).includes('term/status.rs') && cell('Grok', 3).includes('waiting_user'), 'Grok 忙閒與等使用者要盤 ASN 終端讀畫面規則')
  assert.ok(cell('Pi', 3).includes('term/status.rs') && cell('Pi', 3).includes('waiting_user'), 'Pi 等使用者要盤 ASN 終端提問')
  for (const engine of ['Claude', 'Grok', 'Pi']) {
    assert.ok(cell(engine, 3).includes('ASN'), `${engine} 的終端畫面訊號要註明範圍`)
  }
  const doc = read('docs/design/ENGINE-STATUS-MATRIX-4484.md')
  assert.ok(!doc.includes('等使用者只有兩條真訊號'), '結論不能再寫等使用者只有兩條')
  assert.ok(doc.includes('src/launch/'), '基準範圍要含 launch/')
})
