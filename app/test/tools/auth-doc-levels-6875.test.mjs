import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { WEB_ACTION_LEVELS } from '../../../supabase/functions/_shared/web_session.ts'

const doc = fs.readFileSync(new URL('../../../docs/AUTH.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const LEVEL_OF = new Map(Object.entries(WEB_ACTION_LEVELS).flatMap(([level, actions]) => actions.map(a => [a, level])))
const FULLY_LISTED = ['A', 'B', 'C', '待定']

const cellsOf = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
const codesIn = text => [...text.matchAll(/`([^`]+)`/g)].map(m => m[1])
const withoutNotes = text => {
  let out = text
  while (/（[^（）]*）/.test(out)) out = out.replace(/（[^（）]*）/g, '')
  return out
}

function sectionOf(text) {
  const from = text.indexOf('\n### 主控動作四級')
  assert.ok(from >= 0, 'AUTH.md 要有「主控動作四級」這一節')
  const rest = text.slice(from + 1)
  const end = rest.slice(1).search(/\n#{1,3} /)
  return end < 0 ? rest : rest.slice(0, end + 1)
}

function tablesOf(section) {
  const tables = []
  let rows = null
  for (const line of section.split('\n')) {
    if (!line.startsWith('|')) { rows = null; continue }
    if (!rows) tables.push(rows = [])
    rows.push(cellsOf(line))
  }
  return tables.map(([head, , ...body]) => ({ head, body }))
}

const isSummary = t => t.head[0] === '級'
const levelOfCell = cell => cell.split(' ')[0]

function claimsOf(text) {
  return tablesOf(sectionOf(text)).flatMap(t => isSummary(t)
    ? t.body.flatMap(row => codesIn(row[2]).map(name => ({ name, level: levelOfCell(row[0]), summary: true })))
    : t.body.flatMap(row => codesIn(withoutNotes(row[0])).map(name => ({ name, level: row[1], summary: false }))))
}

const namesOf = pattern => {
  if (!pattern.includes('*')) return LEVEL_OF.has(pattern) ? [pattern] : []
  const re = new RegExp(`^${pattern.replace(/\*/g, '.*')}$`)
  return [...LEVEL_OF.keys()].filter(a => re.test(a))
}

function problemsOf(text) {
  const problems = []
  const listed = new Map(FULLY_LISTED.map(level => [level, new Set()]))
  for (const { name, level, summary } of claimsOf(text)) {
    const names = namesOf(name)
    if (!names.length) problems.push(`${name}：文件有寫，程式的級別表沒有`)
    for (const a of names) {
      if (LEVEL_OF.get(a) !== level) problems.push(`${a}：文件寫 ${level}，程式是 ${LEVEL_OF.get(a)}`)
      if (summary) listed.get(level)?.add(a)
    }
  }
  for (const [level, seen] of listed) {
    for (const a of WEB_ACTION_LEVELS[level]) if (!seen.has(a)) problems.push(`${a}：程式是 ${level}，四級那張表沒列`)
  }
  return problems
}

const pendingTable = text => {
  const t = tablesOf(sectionOf(text)).find(x => x.head[2] === '還沒定的是什麼')
  assert.ok(t, 'AUTH.md 要有「還沒定的」那張表')
  return t.body.flatMap(row => codesIn(withoutNotes(row[0])))
}

test('#6875 AUTH.md 每張級別表的每個動作都跟 WEB_ACTION_LEVELS 一致，A、B、C 與待定一個不漏', () => {
  assert.deepEqual(problemsOf(doc), [])
})

test('#6875「還沒定的」那張表剛好是程式裡待定的動作', () => {
  assert.deepEqual(pendingTable(doc).sort(), [...WEB_ACTION_LEVELS['待定']].sort())
})

test('#6875 逐列比對抓得到改錯級別、漏列與多列', () => {
  const swap = (from, to) => {
    assert.ok(doc.includes(from), `AUTH.md 找不到要改壞的字：${from}`)
    return problemsOf(doc.replace(from, to))
  }
  assert.deepEqual(swap('| `device_code_approve` | D |', '| `device_code_approve` | B |'), ['device_code_approve：文件寫 B，程式是 D'])
  assert.deepEqual(swap('| `term_view_report` | C |', '| `term_view_report` | A |'), ['term_view_report：文件寫 A，程式是 C'])
  assert.deepEqual(swap('（`term_view_report`，看畫面的人那端）', ''), ['term_view_report：程式是 C，四級那張表沒列'])
  assert.deepEqual(swap('| `device_code_peek` | A |', '| `device_code_peek`、`guest_room_list` | A |'), ['guest_room_list：文件有寫，程式的級別表沒有'])
})
