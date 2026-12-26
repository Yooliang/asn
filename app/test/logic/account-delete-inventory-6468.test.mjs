import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const MIGRATIONS = 'supabase/migrations'
const DOC = 'docs/design/ACCOUNT-DELETE.md'
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
const files = fs.readdirSync(path.join(root, MIGRATIONS)).filter(f => f.endsWith('.sql')).sort()
const sources = new Map(files.map(f => [f, read(`${MIGRATIONS}/${f}`)]))

const NON_SQL = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g
const statementsOf = sql => sql.replace(NON_SQL, ' ').split(';').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
const ACTIONS = { cascade: '跟著刪', 'set null': '變空' }
const REFERENCES = /\breferences ([\w.]+) ?(?:\([^)]*\))?(?:.*?\bon delete (cascade|set null))?/i
const names = text => text.split(',').map(s => s.trim()).join(', ')

function topLevelParts(text) {
  const parts = ['']
  let depth = 0
  for (const ch of text) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) parts.push('')
    else parts[parts.length - 1] += ch
  }
  return parts.map(p => p.trim()).filter(Boolean)
}

function addDefinition(table, name, definition, file) {
  const constraint = definition.match(/^(?:constraint (\w+) )?(primary key|foreign key|unique|check|exclude)\b/i)
  const target = definition.match(REFERENCES)
  const link = columns => ({ columns, refTable: target[1], action: ACTIONS[target[2]?.toLowerCase()] ?? '擋下', file })
  if (constraint) {
    if (constraint[2].toLowerCase() !== 'foreign key') return
    const columns = names(definition.match(/foreign key ?\(([^)]*)\)/i)[1])
    table.links.set(constraint[1] ?? `${name}_${columns.replaceAll(', ', '_')}_fkey`, link(columns))
    return
  }
  const [, column, type] = definition.match(/^(\w+) (\w+)/)
  if (table.columns.has(column)) return
  table.columns.set(column, { type: type.toLowerCase(), file })
  if (target) table.links.set(`${name}_${column}_fkey`, link(column))
}

function finalTables(entries) {
  const tables = new Map()
  for (const [file, sql] of entries) {
    for (const statement of statementsOf(sql)) {
      const created = statement.match(/^create table (?:if not exists )?([\w.]+) ?(\(.*\)|as\b)/i)
      const altered = statement.match(/^alter table (?:if exists )?(?:only )?([\w.]+) (.*)$/i)
      const dropped = statement.match(/^drop table (?:if exists )?(.*?)(?: cascade| restrict)?$/i)
      if (created && !tables.has(created[1])) {
        const table = { file, columns: new Map(), links: new Map() }
        tables.set(created[1], table)
        const short = created[1].split('.').pop()
        if (created[2].startsWith('(')) for (const part of topLevelParts(created[2].slice(1, -1))) addDefinition(table, short, part, file)
      }
      if (altered && tables.has(altered[1])) {
        const table = tables.get(altered[1])
        for (const part of topLevelParts(altered[2])) {
          const added = part.match(/^add (?:column )?(?:if not exists )?(.*)$/i)
          const gone = part.match(/^drop (constraint|column) (?:if exists )?(\w+)/i)
          assert.doesNotMatch(part, /^rename\b/i, `${file} 有改名，這支測試的讀法要一起補：${part}`)
          if (added) addDefinition(table, altered[1].split('.').pop(), added[1], file)
          if (gone?.[1].toLowerCase() === 'constraint') table.links.delete(gone[2])
          if (gone?.[1].toLowerCase() === 'column') table.columns.delete(gone[2])
        }
      }
      if (dropped) for (const name of topLevelParts(dropped[1])) tables.delete(name)
    }
  }
  return tables
}

const cellsOf = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())
const quoted = text => [...text.matchAll(/`([^`]+)`/g)].map(m => m[1])

const doc = fs.existsSync(path.join(root, DOC)) ? read(DOC) : ''
const rows = doc.split('\n').filter(l => /^\| `(relay|public)\.\w+` \|/.test(l)).map(cellsOf)
const rowOf = name => rows.find(r => r[0] === `\`${name}\``)
const tables = finalTables(sources)
const linkText = l => `\`${l.columns}\`→\`${l.refTable}\` ${l.action}`

function goneWithLogin() {
  const gone = new Set(['auth.users'])
  for (let before = 0; before !== gone.size;) {
    before = gone.size
    for (const [name, t] of tables) if ([...t.links.values()].some(l => l.action === '跟著刪' && gone.has(l.refTable))) gone.add(name)
  }
  return gone
}

test('#6468 資料庫裡每張表都在盤點清單有一列，已經刪掉的表不留在清單上', () => {
  assert.ok(tables.size > 70, `從 migration 只讀到 ${tables.size} 張表，讀法可能壞了`)
  const listed = rows.map(r => quoted(r[0])[0])
  assert.deepEqual(listed.filter((n, i) => listed.indexOf(n) !== i), [], `${DOC} 有重複的列`)
  assert.deepEqual([...tables.keys()].filter(n => !listed.includes(n)).sort(), [], `這些表還沒寫進 ${DOC}：補一列，寫明刪帳號時會不會跟著刪`)
  assert.deepEqual(listed.filter(n => !tables.has(n)).sort(), [], `這些表已經不在，把 ${DOC} 那一列拿掉`)
})

test('#6468 每張表的外鍵與「刪掉時會怎樣」跟 migration 套完的結果一樣', () => {
  for (const [name, table] of tables) {
    const written = [...rowOf(name)[2].matchAll(/`[^`]+`→`[^`]+` (?:跟著刪|變空|擋下)/g)].map(m => m[0]).sort()
    assert.deepEqual(written, [...table.links.values()].map(linkText).sort(), `${name} 的外鍵欄`)
  }
})

test('#6468 刪登入帳號那一列時會不會跟著刪，照外鍵推得出來', () => {
  const gone = goneWithLogin()
  assert.ok(gone.has('relay.line_identities'), 'LINE 代號要跟著登入帳號刪')
  for (const [name, table] of tables) {
    const emptied = [...table.links.values()].filter(l => l.refTable === 'auth.users' && l.action === '變空').map(l => `\`${l.columns}\``)
    const want = gone.has(name) ? '跟著刪' : emptied.length ? `留著，${emptied.join('、')}變空` : '留著'
    assert.equal(rowOf(name)[3], want, `${name} 的「刪登入帳號時」`)
  }
})

test('#6468 文件寫的張數跟表格列數一樣', () => {
  const written = pattern => {
    const found = [...doc.matchAll(pattern)].map(m => Number(m[1]))
    assert.ok(found.length > 0, `${DOC} 找不到寫張數的那一句：${pattern}`)
    return found
  }
  const automatic = rows.filter(r => r[3] !== '留著').map(r => quoted(r[0])[0]).sort()
  const summary = doc.split('\n| 會自動處理的表 |')[1].split('\n\n')[0].split('\n').slice(2).map(l => quoted(cellsOf(l)[0])[0]).sort()
  assert.deepEqual(summary, automatic, '第一節「會自動處理的表」要跟第三節「刪登入帳號時」不是留著的那幾列一樣')
  assert.deepEqual(written(/共 (\d+) 張/g), [rows.length], '第三節寫的總張數')
  assert.deepEqual(written(/只有(?:上面)? ?(\d+) 張表/g), [automatic.length, automatic.length], '刪登入帳號時會自動處理的張數')
})

test('#6468 存使用者代號的欄位都列在那張表的列上，列出的欄位真的存在', () => {
  for (const [name, table] of tables) {
    const listed = quoted(rowOf(name)[1])
    const user = [...table.columns].filter(([c, v]) => v.type === 'uuid' && /user|_by$/.test(c)).map(([c]) => c)
    assert.deepEqual(user.filter(c => !listed.includes(c)), [], `${name} 有存使用者代號的欄位沒寫`)
    assert.deepEqual(listed.filter(c => !table.columns.has(c)), [], `${name} 列了不存在的欄位`)
  }
})

test('#6468 每列的依據寫得到建表、外鍵與使用者欄位的那幾支 migration，而且標了怎麼查的', () => {
  for (const [name, table] of tables) {
    const row = rowOf(name)
    const cited = quoted(row[5])
    const user = quoted(row[1]).map(c => table.columns.get(c).file)
    const need = new Set([table.file, ...user, ...[...table.links.values()].map(l => l.file)])
    assert.deepEqual([...need].filter(f => !cited.includes(f)), [], `${name} 的依據少寫`)
    for (const f of cited) assert.ok(sources.get(f)?.includes(name.split('.')[1]), `${name} 的依據 ${f} 不存在或沒提到這張表`)
    assert.match(row[6], /^(讀程式確認|推測)$/, `${name} 沒標讀程式確認或推測`)
    assert.ok(row[4], `${name} 沒寫會不會自己到期`)
  }
})

test('#6468 文件引用的檔案都在', () => {
  const paths = quoted(doc).filter(p => /^(app|cloudflare|docs|site_official|supabase)\/[^\s]*\.\w+$/.test(p))
  assert.ok(paths.length > 10, `只讀到 ${paths.length} 個檔名`)
  assert.deepEqual(paths.filter(p => !fs.existsSync(path.join(root, p))), [])
})
