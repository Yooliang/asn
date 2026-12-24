import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { evaluateTable } from '../text-rules/engine.mjs'

const read = p => fs.readFileSync(new URL('../../../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const DOC = 'docs/英文用詞對照.md'
const HEAD = ['中文', '英文寫法', '不用的寫法', '狀態', '說明']
const CODE = /`([^`]+)`/g

const cellsOf = line => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())

export function termRows(doc) {
  const rows = [], errs = []
  let on = false
  doc.split('\n').forEach((line, i) => {
    if (!line.startsWith('|')) { on = false; return }
    const cells = cellsOf(line)
    if (cells.join() === HEAD.join()) { on = true; return }
    if (!on || cells.every(c => /^:?-+:?$/.test(c))) return
    const [zh, en, banned] = cells
    const words = [...(banned ?? '').matchAll(CODE)].map(m => m[1].trim())
    if (cells.length !== HEAD.length || !zh || !en) errs.push(`第 ${i + 1} 行：要有 ${HEAD.length} 欄，中文與英文寫法不能空白`)
    else if (banned !== '無' && (!words.length || banned.replace(CODE, '').replace(/[、\s]/g, ''))) errs.push(`第 ${i + 1} 行「${zh}」：「不用的寫法」一個說法一對反引號、用頓號隔開，沒有就寫「無」`)
    rows.push({ zh, en, banned: words })
  })
  return { rows, errs }
}

const wordRe = word => new RegExp(`(?<![A-Za-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?![A-Za-z0-9])`, 'i')

export const bannedHits = (rows, table) => rows.flatMap(r => r.banned.flatMap(word =>
  evaluateTable({ op: 'notMatch', pat: wordRe(word) }, table).map(f => `${f.key || '字串表'}：${f.key ? `用了「${word}」，「${r.zh}」要寫 ${r.en}` : f.reason}`)))

export const selfHits = rows => rows.flatMap(r => r.banned.flatMap(word =>
  rows.filter(o => wordRe(word).test(o.en)).map(o => `「${r.zh}」不用 ${word}，但「${o.zh}」的英文寫法是 ${o.en}`)))

const { rows, errs } = termRows(read(DOC))
const doc = (...lines) => [`| ${HEAD.join(' | ')} |`, '|---|---|---|---|---|', ...lines].join('\n')
const sample = termRows(doc('| 夥伴 | Partner | `Buddy`、`Buddies` | 草稿 | |', '| 額度 | Quota | `Usage limit` | 草稿 | |', '| 設備 | Device | 無 | 草稿 | |'))

test('#6711 用詞表每一列都讀得到，「不用的寫法」照格式寫', () => {
  assert.ok(rows.length >= 100 && rows.some(r => r.banned.length), `${DOC} 只讀到 ${rows.length} 列，表頭或欄位順序改了要一起改這支`)
  assert.deepEqual(errs, [])
})

test('#6711 用詞表自己不打架：一個詞的英文寫法沒有用到別列標為不用的說法', () => {
  assert.deepEqual(selfHits(rows), [])
})

test('#6711 英文字串表沒有用到標為「不用」的寫法', () => {
  assert.deepEqual(bannedHits(rows, JSON.parse(read('shared/i18n/en.json'))), [])
})

test('#6711 用了不用的寫法會抓到，並說出該寫哪個', () => {
  const hit = text => bannedHits(sample.rows, { 'chat.x': text })
  assert.deepEqual(hit('Add a buddy to {name}'), ['chat.x：用了「Buddy」，「夥伴」要寫 Partner'])
  assert.equal(hit('BUDDIES are online').length, 1)
  assert.equal(hit('You hit the usage  limit.').length, 1)
  assert.equal(hit('Buddy-only').length, 1)
})

test('#6711 整個詞才算，正確的寫法不誤擋', () => {
  for (const text of ['New partner', 'Buddyless', 'Usage limits', 'Usage this week', 'Device']) assert.deepEqual(bannedHits(sample.rows, { 'chat.x': text }), [], text)
})

test('#6711 字串表是空的不會靜默變綠', () => {
  assert.ok(bannedHits(sample.rows, {}).length)
})

test('#6711 格式寫錯的列、自己打架的詞都會抓到', () => {
  for (const line of ['| 夥伴 | Partner | Buddy | 草稿 | |', '| 夥伴 | Partner | `Buddy` 等 | 草稿 | |', '| 夥伴 | Partner | | 草稿 | |', '| 夥伴 | | 無 | 草稿 | |', '| 夥伴 | Partner | 無 | 草稿 |']) assert.equal(termRows(doc(line)).errs.length, 1, line)
  assert.deepEqual(sample.errs, [])
  assert.deepEqual(selfHits(termRows(doc('| 群組 | Group | `Room` | 草稿 | |', '| 會議 | Meeting room | 無 | 草稿 | |')).rows), ['「群組」不用 Room，但「會議」的英文寫法是 Meeting room'])
})
