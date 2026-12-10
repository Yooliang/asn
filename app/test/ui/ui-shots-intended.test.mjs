import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadIntended, parseIntended } from '../smoke/shots/ui-shots-intended.mjs'
import { formatReport, rowStatus, strictFailed } from '../smoke/shots/ui-shots-lib.mjs'

const KNOWN = new Set(['m-a', 'm-b'])
const doc = (scenarios, reason = '切換列顯示回來') => JSON.stringify({ reason, scenarios })
const SAME = { structDiff: 0, pixel: { ratio: 0 } }
const CHANGED = { structDiff: 2, pixel: { ratio: 0.1 } }

function tree(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-intended-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dir = path.join(root, 'test', 'golden', 'shots-intended')
  fs.mkdirSync(path.join(root, 'ui'))
  if (files) {
    fs.mkdirSync(dir, { recursive: true })
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
  }
  return path.join(root, 'ui')
}

test('#3299 只認這張 PR 新增的清單檔：基準版已經有的不算，內容改了也不算', t => {
  const base = tree(t, { '100.json': doc(['m-a']) })
  const added = loadIntended(base, tree(t, { '100.json': doc(['m-a', 'm-b']), '200.json': doc(['m-b']) }), KNOWN)
  assert.deepEqual([...added.names.keys()], ['m-b'])
  assert.equal(added.names.get('m-b').file, '200.json')
  assert.equal(loadIntended(base, base, KNOWN).names.size, 0, '併進去之後自動失效')
  assert.deepEqual([...loadIntended(tree(t), base, KNOWN).names.keys()], ['m-a'], '基準版還沒有這個資料夾')
  assert.equal(loadIntended(base, tree(t), KNOWN).names.size, 0)
})

test('#3299 清單寫壞（不是 JSON、缺原因、空清單、片段或不存在的情境）記成問題、不放行', () => {
  const bad = [['壞.json', '{'], ['缺原因.json', doc(['m-a'], ' ')], ['空.json', doc([])], ['片段.json', doc(['m-'])], ['萬用.json', doc(['*'])]]
  const r = parseIntended(bad.map(([file, text]) => ({ file, text })), KNOWN)
  assert.equal(r.names.size, 0)
  assert.equal(r.problems.length, bad.length)
  assert.equal(strictFailed({ rows: [{ name: 'm-a', ...SAME }], cjk: { ok: true }, intended: r }), true)
})

test('#3299 只放行指名情境的差異：掛不上、空白頁、沒指名的照樣紅；指名了卻沒差異也紅', () => {
  const listed = { name: 'm-a', intended: '200.json' }
  const strict = row => strictFailed({ rows: [row], cjk: { ok: true }, opts: { pixelTolerance: 0 } })
  assert.equal(rowStatus({ ...listed, ...CHANGED }), 'intended')
  assert.equal(strict({ ...listed, ...CHANGED }), false)
  assert.equal(strict({ name: 'm-b', ...CHANGED }), true)
  assert.equal(rowStatus({ ...listed, ...SAME }), 'unused')
  assert.equal(strict({ ...listed, ...SAME }), true)
  assert.equal(rowStatus({ ...listed, ...CHANGED, error: '沒有掛上' }), 'error')
  assert.equal(rowStatus({ ...listed, ...CHANGED, blank: true }), 'blank')
})

test('#3299 報告列出故意的差異與原因；有沒指名的差異時寫明怎麼指名', () => {
  const intended = parseIntended([{ file: '200.json', text: doc(['m-a']) }], KNOWN)
  const cjk = { ok: true, why: 'x' }
  const allowed = formatReport({ rows: [{ name: 'm-a', intended: '200.json', ...CHANGED }], cjk, intended })
  assert.match(allowed, /故意的差異（已指名、放行）1 個：m-a（200\.json：切換列顯示回來）/)
  assert.match(allowed, /有差異或錯誤 0 個/)
  assert.ok(!allowed.includes('故意改畫面的話'))
  const other = formatReport({ rows: [{ name: 'm-b', ...CHANGED }], cjk, intended })
  assert.match(other, /故意改畫面的話：新增 `app\/test\/golden\/shots-intended\/<單號>\.json`/)
  assert.match(formatReport({ rows: [], intended: parseIntended([{ file: '壞.json', text: '{' }], KNOWN) }), /清單有問題：\*\* 壞\.json/)
})

test('#3299 比對工具把清單接進每一列、報告與嚴格判定', () => {
  const tool = fs.readFileSync(new URL('../smoke/shots/ui-shots.mjs', import.meta.url), 'utf8')
  assert.match(tool, /const intended = loadIntended\(baseUi, newUi, /)
  assert.match(tool, /intended: intended\.names\.get\(sc\.name\)\?\.file/)
  assert.match(tool, /formatReport\(\{ rows, meta, cjk, coverageMissing: cov\.missing, opts, intended \}\)/)
  assert.match(tool, /strictFailed\(\{ rows, cjk, opts, intended, /)
})
