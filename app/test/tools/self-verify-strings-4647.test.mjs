import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { parseVerifyChecklist, tickableItems } from '../../../ci/self-verify.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8')
const fixture = read('app/test/fixtures/self-verify-4647/checklist-4647.md')
const table = JSON.parse(read('app/test/fixtures/self-verify-4647/strings-4647.json'))
const checklist = parseVerifyChecklist(fixture)
const KINDS = ['機器', '人工']
const MULTI = [4553, 4533, 4215]

test('#4647 fixture 是清單本文快照：註明來源與日期，解析出 17 行、16 個單號（#3816 兩步各一行）', () => {
  assert.ok(fixture.includes('來源：#4647'), 'fixture 要註明來源')
  assert.ok(fixture.includes('快照日期：2026-12-16'), 'fixture 要註明快照日期')
  assert.equal(checklist.length, 17)
  assert.equal(new Set(checklist.map(item => item.issue)).size, 16)
  assert.equal(checklist.filter(item => item.issue === 3816).length, 2)
})

test('#4647 對照表 17 行全覆蓋：單號與清單逐行相同順序、無重複、無遺漏', () => {
  assert.ok(table['來源'].includes('#4647'), '對照表要註明來源')
  assert.equal(table['日期'], '2026-12-16')
  assert.equal(table.rows.length, 17)
  assert.deepEqual(table.rows.map(row => row.issue), checklist.map(item => item.issue))
  assert.equal(new Set(table.rows.map(row => row.issue)).size, 16)
})

test('#4647 每句建議自驗字串都是對應清單行的逐字子字串，且只對到那一行', () => {
  const seen = new Set()
  for (const [index, row] of table.rows.entries()) {
    assert.ok(Array.isArray(row.items) && row.items.length >= 1, `#${row.issue} 至少要一句字串`)
    for (const item of row.items) {
      assert.ok(item.trim().length >= 4, `#${row.issue} 字串太短會含糊對上：「${item}」`)
      assert.ok(checklist[index].text.includes(item), `#${row.issue} 字串不是清單行逐字子字串：「${item}」`)
      assert.equal(checklist.filter(line => line.text.includes(item)).length, 1, `#${row.issue} 字串對到不只一行：「${item}」`)
      assert.ok(!seen.has(item), `字串重複：「${item}」`)
      seen.add(item)
    }
  }
})

test('#4647 分類值合法且每行有理由', () => {
  for (const row of table.rows) {
    assert.ok(KINDS.includes(row.kind), `#${row.issue} 分類不合法：「${row.kind}」`)
    assert.ok(typeof row.reason === 'string' && row.reason.trim().length >= 10, `#${row.issue} 要寫分類理由`)
  }
  assert.ok(table.rows.some(row => row.kind === '機器'), '要有機器類')
  assert.ok(table.rows.some(row => row.kind === '人工'), '要有人工類')
})

test('#4647 一行綁多件事的三行：字串拆得出子項，理由註明整行勾風險', () => {
  for (const issue of MULTI) {
    const row = table.rows.find(r => r.issue === issue)
    assert.ok(row, `#${issue} 不在對照表`)
    assert.ok(row.items.length >= 2, `#${issue} 要拆成至少兩個子項字串`)
    assert.ok(row.reason.includes('整行勾風險'), `#${issue} 理由要註明整行勾風險`)
  }
  for (const row of table.rows.filter(r => r.items.length >= 2)) {
    assert.ok(row.reason.includes('整行勾風險'), `#${row.issue} 有多個子項，理由要註明整行勾風險`)
  }
})

test('#3816 試點：launcher.rs 寫的那一行常數在對照表裡，且只勾到擋下那一行、不勾開得起來那一行', () => {
  const rs = read('app/src-tauri/src/bridge/launcher.rs')
  const found = /const SELF_VERIFY_HEADLESS_SAME_NAME: &str = "([^"]+)";/.exec(rs)
  assert.ok(found, 'launcher.rs 要有 SELF_VERIFY_HEADLESS_SAME_NAME 常數')
  const line = found[1]
  const m = /^\[自驗 #3816\] (.+) 過$/.exec(line)
  assert.ok(m, `格式不對：${line}`)
  const row = table.rows.find(r => r.issue === 3816 && r.items.includes(m[1]))
  assert.ok(row, '常數裡的項目字串要在對照表裡')
  const ticked = tickableItems(fixture, line)
  assert.equal(ticked.length, 1)
  assert.ok(ticked[0].text.includes('應被擋'))
  assert.ok(!ticked.some(item => item.text.includes('應開得起來')))
})

test('#3816 試點第二行：self_verify.rs 的常數在對照表裡，且只勾到開得起來那一行、不勾擋下那一行', () => {
  const rs = read('app/src-tauri/src/bridge/launcher/self_verify.rs')
  const found = /const REOPEN_LINE: &str = "([^"]+)";/.exec(rs)
  assert.ok(found, 'self_verify.rs 要有 REOPEN_LINE 常數')
  const m = /^\[自驗 #3816\] (.+) 過$/.exec(found[1])
  assert.ok(m, `格式不對：${found[1]}`)
  assert.ok(table.rows.some(r => r.issue === 3816 && r.items.includes(m[1])), '常數裡的項目字串要在對照表裡')
  const ticked = tickableItems(fixture, found[1])
  assert.equal(ticked.length, 1)
  assert.ok(ticked[0].text.includes('應開得起來'))
})
