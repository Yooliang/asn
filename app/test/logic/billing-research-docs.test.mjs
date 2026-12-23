import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const doc = read('docs/design/BILLING-RESEARCH.md')

const section = title => {
  const start = doc.indexOf(`## ${title}`)
  assert.ok(start >= 0, `找不到「${title}」這一節`)
  const next = doc.indexOf('\n## ', start + 1)
  return doc.slice(start, next < 0 ? undefined : next)
}

const tableOf = (text, firstHeader) => {
  const lines = text.split('\n')
  const at = lines.findIndex(line => line.startsWith(`| ${firstHeader} |`))
  assert.ok(at >= 0, `找不到第一欄是「${firstHeader}」的表`)
  const cells = line => line.split('|').slice(1, -1).map(cell => cell.trim())
  const rows = []
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith('|')) break
    rows.push(cells(line))
  }
  return { head: cells(lines[at]), rows }
}

const assertFilled = ({ head, rows }) => {
  for (const row of rows) {
    assert.equal(row.length, head.length, `「${row[0]}」這一列的欄數跟表頭不同`)
    assert.ok(row.every(cell => cell.length > 0), `「${row[0]}」這一列有空白格`)
  }
}

const LINK = /\]\(https:\/\/[^)\s]+\)/
const DATE = /20\d\d-\d\d-\d\d/

test('#6419 條款表的廠商跟用量盤點的廠商清單一致，每列有官方連結與日期', () => {
  const vendors = tableOf(read('docs/design/USAGE-VENDORS.md'), '廠牌').rows.map(row => row[0])
  const terms = tableOf(section('一、各模型廠商條款'), '廠商')
  assert.deepEqual(terms.rows.map(row => row[0]), vendors)
  assertFilled(terms)
  for (const row of terms.rows) {
    assert.match(row.at(-2), LINK, `${row[0]} 要有官方連結`)
    assert.match(row.at(-1), DATE, `${row[0]} 要有查的日期`)
    if (row[2] === '條文沒寫清楚') assert.match(row[3], /看不出來的.*「/, `${row[0]} 要指出是哪一句看不出來`)
  }
})

test('#6423 手機商店五個問題在兩家商店都有答案與官方連結', () => {
  const text = section('二、手機商店的抽成與規定')
  const stores = tableOf(text, '問題')
  assert.deepEqual(stores.head, ['問題', 'Google Play', 'App Store'])
  for (const word of ['內購', '抽成', '引導', '不提供購買入口', '台灣']) {
    assert.ok(stores.rows.some(row => row[0].includes(word)), `缺「${word}」這一題`)
  }
  assertFilled(stores)
  for (const row of stores.rows) {
    assert.match(row[1], /\]\(https:\/\/support\.google\.com\//, `「${row[0]}」的 Google Play 要有官方連結`)
    assert.match(row[2], /\]\(https:\/\/developer\.apple\.com\//, `「${row[0]}」的 App Store 要有官方連結`)
  }
  assert.match(text, /查的日期都是 20\d\d-\d\d-\d\d/)
})
