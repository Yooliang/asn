import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { declarations, leftovers } from '../helpers/px-rules-6881.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SPEC = fs.readFileSync(path.join(root, 'docs/畫面規範.md'), 'utf8')
const LISTS = path.join(root, 'app/test/golden/px-done')
const done = fs.readdirSync(LISTS).filter(f => f.endsWith('.json')).sort()
  .flatMap(list => JSON.parse(fs.readFileSync(path.join(LISTS, list), 'utf8')).files.map(file => ({ list, file })))
const sheets = done.map(({ file }) => ({ file, text: fs.readFileSync(path.join(root, 'app/ui', file), 'utf8') }))
const check = css => leftovers(SPEC, [{ file: 'x.css', text: css }])

test('#6984 換完變數的樣式檔（golden/px-done 每張單一份清單）裡，不在例外表的字級與間距不准再寫死 px', () => {
  assert.ok(done.length >= 1, '清單讀不到')
  assert.equal(new Set(done.map(d => d.file)).size, done.length, '同一個檔列了兩次')
  for (const { file, text } of sheets) assert.ok(declarations(text).length > 0, `${file} 掃不到宣告`)
  assert.deepEqual(leftovers(SPEC, sheets), [], '改用 var(--fs-*)／var(--sp-*)，對照畫面規範五之二')
})

test('#6984 清單上每個檔，把任何一處變數換回 px 都會紅', () => {
  const back = [[/(?<![\w-])font-size\s*:\s*var\(--fs-\d\)/, 'font-size:12px'], [/(?<![\w-])(padding|margin|gap)\s*:\s*var\(--sp-\d\)/, '$1:8px']]
  for (const { file, text } of sheets) {
    const hits = back.filter(([from]) => from.test(text))
    assert.ok(hits.length > 0, `${file} 沒有用到變數`)
    for (const [from, to] of hits) assert.equal(leftovers(SPEC, [{ file, text: text.replace(from, to) }]).length, 1, `${file} 換回 ${to} 沒有紅`)
  }
})

test('#6984 守門認得例外表、微調值與跟畫面一起算的值，不誤抓', () => {
  for (const css of ['.a{font-size:12px}', '.a{font:700 11px/1 serif}', '.a{padding:0 10px}', '.a{gap:8px}', '@media (max-width:700px){.a{margin:6px 0}}', '.a{padding:3px var(--sp-1) 5px}']) assert.equal(check(css).length, 1, css)
  for (const css of ['.term-badge{font-size:9px}', '.a{font:700 var(--fs-1)/1 serif}', '.a{font:800 var(--fs-3)/22px serif}', '.a{font-size:var(--fs-2,12px)}', '.a{gap:var(--sp-2,8px)}', '.a{padding:2px 0 48px;margin:-7px 0;border:5px solid;width:12px}', '.a{padding:calc(14px + 1vw)}', '.a{font-size:1.2em}']) assert.deepEqual(check(css), [], css)
  assert.equal(check('.rtab{font-size:9px}').length, 1, '例外只給指名的選擇器')
})
