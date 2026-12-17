import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSelfVerifyLog, malformedSelfVerifyLines } from '../../../ci/self-verify.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

export const tableLines = md => md.split('\n').filter(l => l.startsWith('|') && l.includes('[自驗')).map(l => {
  const m = /`(\[自驗[^`]*)`/.exec(l)
  return m ? m[1] : null
})

export const rustFiles = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(e => {
  const rel = `${dir}/${e.name}`
  if (e.isDirectory()) return e.name === 'tests' ? [] : rustFiles(rel)
  return e.name.endsWith('.rs') && !/tests?\.rs$|^tests_|_test\.rs$|_\d+\.rs$/.test(e.name) ? [rel] : []
})

export const constants = files => files.flatMap(f => [...read(f).matchAll(/"(\[自驗[^"]*)"/g)].map(m => ({ file: f, line: m[1] })))

const SRC = 'app/src-tauri/src'
const table = tableLines(read('docs/日誌對照.md'))
const consts = constants(rustFiles(SRC))

test('#4653 日誌對照表登記的自驗行：每一條都寫在反引號裡、都能被判讀程式解析、格式沒有錯', () => {
  assert.ok(table.length >= 2, '至少要有 #3816 的兩條')
  for (const line of table) {
    assert.ok(line, '表上有自驗行卻沒用反引號包出完整一行')
    assert.equal(parseSelfVerifyLog(line).length, 1, `判讀程式解析不出：${line}`)
    assert.deepEqual(malformedSelfVerifyLines(line), [], `格式錯：${line}`)
  }
  assert.equal(new Set(table).size, table.length, '同一行不要登記兩次')
})

test('#4653 日誌對照表登記的每一條自驗行，程式裡都有逐字相同的常數', () => {
  const have = new Set(consts.map(c => c.line))
  for (const line of table) assert.ok(have.has(line), `表上有、程式裡找不到逐字相同的常數：${line}`)
})

test('#4653 程式裡每一個自驗行常數，都登記在日誌對照表（沒登記就紅）', () => {
  assert.ok(consts.length >= 2, '找不到任何自驗常數：掃描路徑壞了？')
  const reg = new Set(table)
  for (const c of consts) assert.ok(reg.has(c.line), `${c.file} 有自驗行常數卻沒登記到日誌對照表：${c.line}`)
})

test('#4653 程式裡的自驗行常數本身格式合法', () => {
  for (const c of consts) {
    assert.equal(parseSelfVerifyLog(c.line).length, 1, `${c.file}：判讀不出 ${c.line}`)
  }
})

test('#4653 守門自己會紅：多一條沒登記的常數、表上少一條、寫錯格式，都被挑出來', () => {
  const fake = [...consts, { file: 'x.rs', line: '[自驗 #1] 假的項目 過' }]
  const reg = new Set(table)
  assert.ok(fake.some(c => !reg.has(c.line)))
  const md = '| 甲 | `[自驗 #9] 缺結果` | x |\n| 乙 | 沒反引號 [自驗 #9] y 過 | x |'
  const got = tableLines(md)
  assert.equal(parseSelfVerifyLog(got[0]).length, 0)
  assert.equal(got[1], null)
  assert.ok(tableLines('| a | `[自驗 #3816] 項目文字 過` |').every(l => parseSelfVerifyLog(l).length === 1))
})

test('#4653 開發紀律六之六寫「一項多步每步各列一行」，引用的判讀測試真的存在', () => {
  const doc = read('docs/開發紀律.md')
  const section = doc.slice(doc.indexOf('## 六之六、自驗紀錄'), doc.indexOf('## 七、後台與資料'))
  assert.match(section, /清單一項含多步時：每一步各列一行/)
  const cited = /「(一筆過對到同單號多行清單就不勾)」/.exec(section)
  assert.ok(cited, '規則要點名判讀測試')
  assert.ok(read('app/test/tools/self-verify-4653.test.mjs').includes(cited[1]), `點名的測試不見了：${cited[1]}`)
})
