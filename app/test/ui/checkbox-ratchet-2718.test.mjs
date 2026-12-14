import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { walk } from '../helpers/hint-classes-scan.mjs'
import { resolveBaseRef, existsAt, showAt } from '../helpers/pr-base.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const GOLDEN = path.join(root, 'test', 'golden', 'checkbox-files.json')
const GOLDEN_GIT = 'app/test/golden/checkbox-files.json'
const MSG = '單一開／關設定要用開關元件 AsnToggle（#2718）；勾選框只留多選挑選、確認接手與連接工具選擇，例外登記在 test/golden/checkbox-files.json 的 note'
const BOX = /type\s*=\s*["']checkbox["']/

export const countBoxLines = text => text.split('\n').filter(l => BOX.test(l)).length
export function compareBoxCounts(baseline, found) {
  const out = { grew: [], spread: [], lowered: [] }
  for (const f of new Set([...Object.keys(baseline), ...Object.keys(found)])) {
    const was = baseline[f] ?? 0
    const now = found[f] ?? 0
    if (now > was && was === 0) out.spread.push(`${f} ${now} 行`)
    else if (now > was) out.grew.push(`${f} ${was} → ${now} 行`)
    else if (now < was) out.lowered.push(`${f} ${was} → ${now} 行`)
  }
  for (const v of Object.values(out)) v.sort()
  return out
}

const files = walk(path.join(root, 'ui')).map(f => path.relative(root, f).split(path.sep).join('/')).sort()
const found = {}
for (const rel of files) {
  const n = countBoxLines(fs.readFileSync(path.join(root, rel), 'utf8'))
  if (n) found[rel] = n
}
const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))

test('#2718 前提：真的掃到 ui 檔，基準與實際都有勾選框（否則守門是空的）', () => {
  assert.ok(files.length > 50, `只掃到 ${files.length} 個檔案`)
  assert.ok(Object.keys(golden.files).length > 0 && Object.keys(found).length > 0)
  assert.deepEqual(Object.keys(golden.files), Object.keys(golden.files).sort(), '基準要排序')
  for (const [f, n] of Object.entries(golden.files)) assert.ok(Number.isInteger(n) && n > 0, `${f} 記錄不合法`)
})

test('#2718 棘輪：任何檔的勾選框行數不准高於基準，新檔也不准出現', () => {
  const { grew, spread } = compareBoxCounts(golden.files, found)
  assert.deepEqual(spread, [], `勾選框不准出現在新的檔。${MSG}`)
  assert.deepEqual(grew, [], `行數增加了。${MSG}`)
})

test('#2718 棘輪：換成開關了就要降基準（基準高於實際＝紅）', () => {
  const { lowered } = compareBoxCounts(golden.files, found)
  assert.deepEqual(lowered, [], '這些檔的勾選框已經減少，請降低 test/golden/checkbox-files.json')
})

test('#2718 基準檔只准降：數字不得高於 PR base（或本機 origin/main）上的基準', t => {
  const { ref, skip } = resolveBaseRef(root)
  if (skip) { t.skip(skip); return }
  if (!existsAt(root, ref, GOLDEN_GIT)) { t.skip(`${ref} 上還沒有基準檔（第一次加入）`); return }
  const main = JSON.parse(showAt(root, ref, GOLDEN_GIT))
  const raised = Object.entries(golden.files).filter(([f, n]) => n > (main.files[f] ?? 0)).map(([f, n]) => `${f} ${main.files[f] ?? 0} → ${n} 行`)
  assert.deepEqual(raised, [], `基準檔只准降，不准升、不准新增檔（${MSG}）`)
})

test('#2718 計數與比對：增加、新檔、減少各自抓得到；沒變是綠', () => {
  assert.equal(countBoxLines('<input type="checkbox">\n<input type=\'checkbox\'>\n<input type="text">'), 2)
  const base = { 'a.mjs': 2, 'b.mjs': 1 }
  assert.deepEqual(compareBoxCounts(base, base), { grew: [], spread: [], lowered: [] })
  assert.deepEqual(compareBoxCounts(base, { ...base, 'a.mjs': 3 }).grew, ['a.mjs 2 → 3 行'])
  assert.deepEqual(compareBoxCounts(base, { ...base, 'c.mjs': 1 }).spread, ['c.mjs 1 行'])
  assert.deepEqual(compareBoxCounts(base, { 'a.mjs': 1 }).lowered, ['a.mjs 2 → 1 行', 'b.mjs 1 → 0 行'])
})
