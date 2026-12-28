import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CONTENT_DIRS, EXCLUDED, addedSinceBase, baselineText, chineseLines, compareCounts, countChineseLines, explainBetter, explainWorse, matchedMovedLines, movedLinesSince, nextBaseline, readBaseline, scanUiChinese, shrinkBaseline,
} from '../../../ci/ui-chinese-ratchet.mjs'
import { existsAt, resolveBaseRef, showAt } from '../helpers/pr-base.mjs'
import { renamedSince } from '../../../ci/comment-lines.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const GOLDEN_GIT = 'app/test/golden/ui-chinese-baseline.json'
const scan = scanUiChinese()
const baseline = readBaseline()
const baseRef = resolveBaseRef(repoRoot).ref
const renames = baseRef ? renamedSince(repoRoot, baseRef) : new Map()
const baseBaseline = baseRef && existsAt(root, baseRef, GOLDEN_GIT) ? JSON.parse(showAt(root, baseRef, GOLDEN_GIT)).files : baseline
const moved = baseRef ? movedLinesSince(repoRoot, baseRef, baseBaseline, scan.files, renames) : {}

test('#6543 前提：掃得到足夠的畫面檔，基準形狀正確，字串表產出檔與簡轉繁字表不算', () => {
  assert.ok(scan.scanned >= Object.keys(baseline).length, `只掃到 ${scan.scanned} 個檔，比基準列的 ${Object.keys(baseline).length} 個還少，守門會是空的`)
  assert.deepEqual([...EXCLUDED], ['app/ui/lib/i18n/catalog.mjs', 'app/ui/lib/voice/s2t-table.mjs'], '不掃的只有字串表產出檔與簡轉繁字表兩支')
  assert.deepEqual([...CONTENT_DIRS], ['app/ui/lib/settings/guides/'], '整篇都是說明文章的資料夾只有使用指引；按鈕、提示這些畫面字不准放進來')
  assert.ok(!Object.keys(scan.files).some(file => file.startsWith(CONTENT_DIRS[0])))
  for (const file of fs.readdirSync(path.join(repoRoot, CONTENT_DIRS[0]))) assert.match(fs.readFileSync(path.join(repoRoot, CONTENT_DIRS[0], file), 'utf8'), /^export default \[\n/, `${file} 只能放文章資料，不放程式`)
  for (const file of EXCLUDED) assert.ok(!(file in scan.files), `${file} 不該算進來`)
  assert.deepEqual(Object.keys(baseline), Object.keys(baseline).sort(), '基準要排序')
  for (const [file, n] of Object.entries(baseline)) {
    assert.match(file, /^app\/ui\/.+\.(mjs|js|html)$/)
    assert.ok(Number.isInteger(n) && n > 0, `${file} 的基準要是正整數`)
  }
})

test('#6543 棘輪（不准增加）：每個檔寫死的中文行數不准超過基準', () => {
  assert.deepEqual(Object.keys(scan.files).filter(file => !(file in baseline)), [], '有寫死中文的檔都要進基準（拆檔搬過去的新檔跑 --update 進基準）')
  const { worse } = compareCounts(baseline, scan.files, renames, moved)
  assert.deepEqual(worse, [], explainWorse(worse))
})

test('#6543 棘輪（只准減少）：中文變少的檔，基準要跟著降', () => {
  const { better } = compareCounts(baseline, scan.files, renames)
  assert.deepEqual(better, [], explainBetter(better))
})

test('#6543 基準檔只准降不准升：每一檔都不准比 PR base 上的基準高', t => {
  const { ref, skip } = resolveBaseRef(root)
  if (skip) { t.skip(skip); return }
  if (!existsAt(root, ref, GOLDEN_GIT)) { t.skip(`${ref} 上還沒有基準檔（第一次加入）`); return }
  const base = JSON.parse(showAt(root, ref, GOLDEN_GIT)).files
  assert.deepEqual(addedSinceBase(base, baseline, renamedSince(repoRoot, ref), moved), [], '基準只准減少：新的寫死中文請搬進字串表，不要放進基準')
})

test('#6543 自證：新加一行寫死中文會被抓，中文註解不算', () => {
  assert.equal(countChineseLines("const a = '取消'\n", '.mjs'), 1)
  assert.equal(countChineseLines('// 取消\nconst a = 1\n', '.mjs'), 0)
  assert.equal(countChineseLines('const a = 1 // 取消\n', '.mjs'), 0)
  assert.equal(countChineseLines('/* 取消 */\nconst a = 1\n', '.mjs'), 0)
  assert.equal(countChineseLines('<p>取消</p>\n<!-- 取消 -->\n', '.html'), 1)
  const { worse } = compareCounts({ 'app/ui/a.mjs': 1 }, { 'app/ui/a.mjs': 2, 'app/ui/b.mjs': 1 })
  assert.deepEqual(worse, [
    { file: 'app/ui/a.mjs', now: 2, allowed: 1 },
    { file: 'app/ui/b.mjs', now: 1, allowed: 0 },
  ])
  assert.match(explainWorse(worse), /app\/ui\/a\.mjs：現在 2 行，基準 1 行/)
})

test('#6543 自證：中文變少而基準沒降會被抓，--update 只降不升', () => {
  const { better } = compareCounts({ 'app/ui/a.mjs': 3, 'app/ui/b.mjs': 1 }, { 'app/ui/a.mjs': 1 })
  assert.deepEqual(better, [
    { file: 'app/ui/a.mjs', allowed: 3, now: 1 },
    { file: 'app/ui/b.mjs', allowed: 1, now: 0 },
  ])
  assert.match(explainBetter(better), /--update/)
  assert.deepEqual(shrinkBaseline({ 'app/ui/a.mjs': 3, 'app/ui/b.mjs': 1 }, { 'app/ui/a.mjs': 1, 'app/ui/c.mjs': 9 }), { 'app/ui/a.mjs': 1 })
  assert.deepEqual(addedSinceBase({ 'app/ui/a.mjs': 1 }, { 'app/ui/a.mjs': 2, 'app/ui/b.mjs': 1 }), ['app/ui/a.mjs', 'app/ui/b.mjs'])
})

test('#6543 自證：改名沿用舊基準，拆檔逐行對照刪掉的舊行，拿別處少掉的行數換新中文照樣紅', () => {
  const renames = new Map([['app/ui/b.mjs', 'app/ui/a.mjs']])
  assert.deepEqual(compareCounts({ 'app/ui/a.mjs': 3 }, { 'app/ui/b.mjs': 3 }, renames).worse, [])
  assert.deepEqual(compareCounts({ 'app/ui/a.mjs': 3 }, { 'app/ui/b.mjs': 4 }, renames).worse,
    [{ file: 'app/ui/b.mjs', now: 4, allowed: 3 }])
  assert.deepEqual(shrinkBaseline({ 'app/ui/a.mjs': 3 }, { 'app/ui/b.mjs': 3 }, renames), { 'app/ui/b.mjs': 3 })
  assert.deepEqual(addedSinceBase({ 'app/ui/a.mjs': 3 }, { 'app/ui/b.mjs': 3 }, renames), [])
  assert.deepEqual(compareCounts({ 'app/ui/a.mjs': 3, 'app/ui/c.mjs': 5 }, { 'app/ui/b.mjs': 4, 'app/ui/c.mjs': 4 }, renames).worse,
    [{ file: 'app/ui/b.mjs', now: 4, allowed: 3 }], '改名加一行、同時別處少一行，仍然要紅')
  assert.deepEqual(shrinkBaseline({ 'app/ui/a.mjs': 3, 'app/ui/c.mjs': 5 }, { 'app/ui/b.mjs': 4, 'app/ui/c.mjs': 4 }, renames),
    { 'app/ui/b.mjs': 3, 'app/ui/c.mjs': 4 })
  assert.deepEqual(addedSinceBase({ 'app/ui/a.mjs': 3, 'app/ui/c.mjs': 5 }, { 'app/ui/b.mjs': 4, 'app/ui/c.mjs': 4 }, renames),
    ['app/ui/b.mjs'])
  const splitMoved = { 'app/ui/b.mjs': 3 }
  assert.deepEqual(compareCounts({ 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 2, 'app/ui/b.mjs': 3 }, new Map(), splitMoved).worse, [])
  assert.deepEqual(shrinkBaseline({ 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 2, 'app/ui/b.mjs': 3 }, new Map(), splitMoved),
    { 'app/ui/a.mjs': 2, 'app/ui/b.mjs': 3 })
  assert.deepEqual(addedSinceBase({ 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 2, 'app/ui/b.mjs': 3 }, new Map(), splitMoved), [])
  assert.deepEqual(compareCounts({ 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 2, 'app/ui/b.mjs': 4 }, new Map(), splitMoved).worse,
    [{ file: 'app/ui/b.mjs', now: 4, allowed: 3 }], '拆檔多出一行對不到的中文要紅')
  assert.deepEqual(shrinkBaseline({ 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 2, 'app/ui/b.mjs': 4 }, new Map(), splitMoved),
    { 'app/ui/a.mjs': 2, 'app/ui/b.mjs': 3 })
  assert.deepEqual(addedSinceBase({ 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 2, 'app/ui/b.mjs': 4 }, new Map(), splitMoved),
    ['app/ui/b.mjs'])
  assert.deepEqual(compareCounts({ 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 3, 'app/ui/b.mjs': 2 }).worse,
    [{ file: 'app/ui/b.mjs', now: 2, allowed: 0 }], '別處少兩行、新檔寫兩句全新的中文，總量沒增也要紅')
  assert.deepEqual(shrinkBaseline({ 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 3, 'app/ui/b.mjs': 2 }), { 'app/ui/a.mjs': 3 })
  assert.deepEqual(addedSinceBase({ 'app/ui/a.mjs': 5 }, { 'app/ui/a.mjs': 3, 'app/ui/b.mjs': 2 }), ['app/ui/b.mjs'])
  assert.deepEqual(matchedMovedLines(["const a = '取消'", "const a = '取消'", "const b = '確定'"],
    { 'app/ui/b.mjs': ["const a = '取消'", "const a = '取消'", "const a = '取消'"], 'app/ui/c.mjs': ["const a = '取消'", "const b = '確定'"] }),
    { 'app/ui/b.mjs': 2, 'app/ui/c.mjs': 1 }, '刪掉的每一行只能被搬走一次，重複行照次數算')
  assert.deepEqual(chineseLines("  const a = '取消'  \nconst b = 1\n", '.mjs'), ["const a = '取消'"], '逐行對照先去掉頭尾空白')
  assert.deepEqual(nextBaseline({ 'app/ui/a.mjs': 1 }, { 'app/ui/a.mjs': 1, 'app/ui/b.mjs': 9 }, new Map(), true),
    { 'app/ui/a.mjs': 1, 'app/ui/b.mjs': 9 })
  assert.deepEqual(nextBaseline({ 'app/ui/a.mjs': 1 }, { 'app/ui/a.mjs': 1, 'app/ui/b.mjs': 9 }),
    { 'app/ui/a.mjs': 1 })
})

test('#6543 自證：基準排序與測試同一種比法，vendor 只認 app/ui 底下那一層', () => {
  const files = { 'app/ui/a_b.mjs': 1, 'app/ui/a-b.mjs': 1, 'app/ui/A.mjs': 1 }
  assert.deepEqual(Object.keys(JSON.parse(baselineText(files)).files), Object.keys(files).sort())
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-chinese-'))
  try {
    fs.mkdirSync(path.join(dir, 'vendor'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'lib', 'vendor'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'vendor', 'top.mjs'), "const a = '取消'\n")
    fs.writeFileSync(path.join(dir, 'lib', 'vendor', 'nested.mjs'), "const a = '取消'\n")
    const found = scanUiChinese(dir)
    assert.equal(found.scanned, 1)
    assert.deepEqual(Object.values(found.files), [1])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
