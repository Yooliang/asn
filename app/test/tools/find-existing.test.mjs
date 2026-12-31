// 現成匯出索引（#2773 第 3 項）：test/tools/find-existing.mjs 與 test/helpers/export-index.mjs。
// 用暫存資料夾裡的小檔驗：註解第一句取對、沒註解的照樣找得到、改一個匯出名輸出跟著變、關鍵字比對、沒找到明白印「沒有現成的」、路徑一律 /；
// 另外對真的 app/ui/lib 驗筆數和同名匯出守門用的掃描結果一致（兩邊用同一個掃描器，不會漂開）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { exportedNames, walk } from '../helpers/dup-exports-scan.mjs'
import { NO_COMMENT, NOT_FOUND, buildIndex, firstSentence, formatEntry, formatResult, indexFile, searchIndex } from '../helpers/export-index.mjs'
import { formatOutlets } from '../helpers/outlet-map.mjs'
import { parseArgs } from './find-existing.mjs'

const CLI = fileURLToPath(new URL('./find-existing.mjs', import.meta.url))
const APP = fileURLToPath(new URL('../../', import.meta.url))

const A = `/** 把秒數轉成「1 分 2 秒」。第二句不要出現。
 * @param {number} n 秒數
 */
export function fmtDuration(n) { return n }

// 大數字轉成短的：1234 → 1,234
// 10 萬以上用「萬」
export const fmtTokens = n => n

// 這是檔頭說明，後面隔了空行，不是 plain 的註解

export function plain() {}

// ---------- 邀請 ----------
export const afterDivider = 1

export const ONE = 1, TWO = 2   // 一行兩個常數

// 本名上面的說明：改名後對外叫 shown
function local() {}
export { local as shown }

const work = go() /* 程式後面順手加的 */
export const afterCode = 1

export { x } from './y'
export default function dflt() {}
`

/** 暫存資料夾：ui/lib 底下放幾支小檔；寫完回根目錄 */
const makeRoot = (files = { 'a.mjs': A }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'find-existing-'))
  for (const [rel, text] of Object.entries(files)) {
    const f = path.join(root, 'ui/lib', rel)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, text)
  }
  return root
}
const rmRoot = root => fs.rmSync(root, { recursive: true, force: true })
const byName = entries => Object.fromEntries(entries.map(e => [e.name, e]))

test('註解第一句取對：區塊註解切在句號、@param 之後不算；// 連續行接起來；隔了空行或只是分隔線的不算', () => {
  const e = byName(indexFile(A, 'ui/lib/a.mjs'))
  assert.equal(e.fmtDuration.comment, '把秒數轉成「1 分 2 秒」')
  assert.equal(e.fmtTokens.comment, '大數字轉成短的：1234 → 1,234 10 萬以上用「萬」')
  assert.equal(e.plain.comment, '', '中間隔了空行的是別段的說明')
  assert.equal(e.afterDivider.comment, '', '分隔線式的標題不是這個匯出的說明')
  assert.equal(e.afterCode.comment, '', '程式後面順手加的 /* */ 不是說明')
  assert.equal(e.ONE.comment, '', '一行兩個常數：名字都收，註解在行尾的不算')
  assert.ok(e.TWO && e.TWO.line === e.ONE.line)
  assert.equal(e.shown.comment, '本名上面的說明：改名後對外叫 shown', '清單寫法：註解看本名宣告的地方')
  assert.equal(e.shown.kind, 'list')
  assert.ok(!('x' in e) && !('dflt' in e), '轉手匯出與 export default 不收')
  assert.equal(e.fmtDuration.line, 4)
  assert.equal(firstSentence(['a'.repeat(100)]), `${'a'.repeat(80)}…`, '太長切在 80 字加「…」')
  assert.equal(firstSentence(['hello world. second', 'x']), 'hello world', '半形句號後面接空白也是句子結尾')
})

test('沒註解的照樣列出、找得到名字，註解欄寫「（沒有註解）」；CRLF 的檔行號與註解一樣對', () => {
  const root = makeRoot({ 'a.mjs': A, 'b.mjs': '// 換行是 CRLF 的檔\r\nexport const crlfThing = 1\r\n\r\nexport const bare = 2\r\n' })
  try {
    const all = buildIndex(root)
    const r = searchIndex(all, ['plain'])
    assert.equal(r.hits.length, 1)
    assert.equal(formatEntry(r.hits[0]), 'plain  [function]  ui/lib/a.mjs:12  （沒有註解）')
    assert.equal(NO_COMMENT, '（沒有註解）')
    const e = byName(all)
    assert.equal(e.crlfThing.comment, '換行是 CRLF 的檔')
    assert.equal(e.crlfThing.line, 2)
    assert.equal(e.bare.line, 4)
  } finally { rmRoot(root) }
})

test('改一個匯出名，輸出跟著變（舊名搜不到、新名搜得到、註解跟著走）', () => {
  const root = makeRoot()
  try {
    const find = k => searchIndex(buildIndex(root), [k]).hits.map(formatEntry)
    assert.deepEqual(find('fmtDuration'), ['fmtDuration  [function]  ui/lib/a.mjs:4  把秒數轉成「1 分 2 秒」'])
    fs.writeFileSync(path.join(root, 'ui/lib/a.mjs'), A.replace('export function fmtDuration', 'export function fmtSeconds'))
    assert.deepEqual(find('fmtDuration'), [], '舊名字搜不到了')
    assert.deepEqual(find('fmtSeconds'), ['fmtSeconds  [function]  ui/lib/a.mjs:4  把秒數轉成「1 分 2 秒」'])
    assert.deepEqual(find('1 分 2 秒').length, 1, '註解也搜得到')
  } finally { rmRoot(root) }
})

test('關鍵字比對：名字、路徑、註解都算，不分大小寫；預設每個都要中，--any 任一個；沒帶關鍵字就是全部', () => {
  const root = makeRoot({ 'a.mjs': A, 'sub/deep.mjs': '// 解析設定檔\nexport function parseConfig() {}\n' })
  try {
    const all = buildIndex(root)
    const names = (ks, o) => searchIndex(all, ks, o).hits.map(h => h.name)
    assert.deepEqual(names(['FMTTOKENS']), ['fmtTokens'], '名字、不分大小寫')
    assert.deepEqual(names(['sub/deep']), ['parseConfig'], '路徑')
    assert.deepEqual(names(['設定檔']), ['parseConfig'], '註解')
    assert.deepEqual(names(['fmt', '萬']), ['fmtTokens'], '兩個關鍵字都要中')
    assert.deepEqual(names(['fmt', '設定檔']), [], '一個中一個不中 → 不算')
    assert.deepEqual(names(['fmtDuration', '設定檔'], { any: true }).sort(), ['fmtDuration', 'parseConfig'], '--any：任一個中')
    assert.equal(names([]).length, all.length, '沒帶關鍵字：全部')
    assert.equal(all.length, 9, 'a.mjs 八個（轉手匯出與 export default 不收）加 deep.mjs 一個')
  } finally { rmRoot(root) }
})

test('沒找到明白印「沒有現成的」，不留空白；太多只印 40 筆並講還有幾筆；--limit 0 全部印', () => {
  const root = makeRoot({ 'many.mjs': Array.from({ length: 45 }, (_, i) => `export const ITEM_${i} = ${i}`).join('\n') })
  try {
    const all = buildIndex(root)
    const none = formatResult(searchIndex(all, ['不存在xyz']), ['不存在xyz'], 'ui/lib')
    assert.ok(none.startsWith(`${NOT_FOUND}：不存在xyz（在 ui/lib 掃了 45 個匯出）`), none)
    assert.notEqual(none.trim(), '')
    const many = formatResult(searchIndex(all, ['item']), ['item'], 'ui/lib').split('\n')
    assert.equal(many.length, 41)
    assert.match(many[40], /^還有 5 筆沒印，請加關鍵字縮小範圍/)
    const full = formatResult(searchIndex(all, ['item'], { limit: 0 }), ['item'], 'ui/lib').split('\n')
    assert.equal(full.length, 45)
  } finally { rmRoot(root) }
})

test('路徑一律用 /（Windows 與 Linux 輸出一樣）、依檔案路徑與行號排序；prefix 加在最前面', () => {
  const root = makeRoot({ 'z.mjs': 'export const Z = 1\n', 'a/b/deep.mjs': 'export const D = 1\n', 'a.mjs': 'export const Y = 1\nexport const X = 2\n' })
  try {
    const all = buildIndex(root, { prefix: 'app/' })
    assert.ok(all.every(e => !e.file.includes('\\') && e.file.startsWith('app/ui/lib/')))
    assert.deepEqual(all.map(e => `${e.file}:${e.line}`), ['app/ui/lib/a.mjs:1', 'app/ui/lib/a.mjs:2', 'app/ui/lib/a/b/deep.mjs:1', 'app/ui/lib/z.mjs:1'])
  } finally { rmRoot(root) }
})

test('命令列整條路：命中印一行一筆、沒找到印「沒有現成的」、--any、--limit 錯了退出碼 2', () => {
  const root = makeRoot()
  try {
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--root', root], { encoding: 'utf8' })
    const hit = run('fmtTokens')
    assert.equal(hit.status, 0)
    assert.equal(hit.stdout.trim(), 'fmtTokens  [const]  ui/lib/a.mjs:8  大數字轉成短的：1234 → 1,234 10 萬以上用「萬」')
    const none = run('沒這回事')
    assert.equal(none.status, 0)
    assert.match(none.stdout, /^沒有現成的：沒這回事（在 ui\/lib 掃了 8 個匯出）/)
    assert.equal(run('--any', 'fmtTokens', 'plain').stdout.trim().split('\n').length, 2)
    const bad = run('--limit', 'abc')
    assert.equal(bad.status, 2)
    assert.match(bad.stderr, /--limit 後面要接 0 或正整數/)
    assert.deepEqual(parseArgs(['a', '--any', 'b', '--limit', '5']), { keywords: ['a', 'b'], any: true, limit: 5, root: null })
  } finally { rmRoot(root) }
})

// ───────── 以下七條是 #2872 一審（asn調查員）找到的測試缺口：實作本來就對，只是拿掉處理沒有測試會紅 ─────────
/** 把幾行接成一支檔，回 { 名字: 索引筆 } */
const indexOf = lines => byName(indexFile(lines.join('\n'), 'ui/lib/x.mjs'))

test('缺口①區塊註解沒有句號就接 @param：只取 @param 以前的字，參數說明（含它的句號）不進註解', () => {
  const e = indexOf([
    '/**', ' * 把秒數轉成短字串', ' * @param {number} n 秒數。這句不能進來', ' */', 'export function noPeriod(n) { return n }',
  ])
  assert.equal(e.noPeriod.comment, '把秒數轉成短字串')
})

test('缺口②區塊註解裡的分隔線不算說明（跟 // 連續行一樣處理）；整段只有分隔線就是沒註解', () => {
  const e = indexOf([
    '/**', ' * ---------- 分段 ----------', ' * 真正的說明', ' */', 'export const inBlock = 1', '',
    '/**', ' * ═══ 用量 ═══', ' */', 'export const onlyDivider = 1',
  ])
  assert.equal(e.inBlock.comment, '真正的說明')
  assert.equal(e.onlyDivider.comment, '')
})

test('缺口③分隔線的形狀：前後都要有 3 個以上的裝飾字才算；只有前面、只有後面、只有 2 個的當成說明', () => {
  const e = indexOf([
    '// ---------- 只有前面的裝飾', 'export const lead = 1', '',
    '// 只有後面的裝飾 ----------', 'export const trail = 1', '',
    '// -- 兩個不夠 --', 'export const two = 1', '',
    '// --- 三個就算 ---', 'export const three = 1', '',
    '// ═══ 用量 ═══', 'export const boxChar = 1', '',
    '// =====', 'export const bar = 1', '',
    '// ---- 區段 ----', '// 真正的說明', 'export const underDivider = 1',
  ])
  assert.equal(e.lead.comment, '---------- 只有前面的裝飾')
  assert.equal(e.trail.comment, '只有後面的裝飾 ----------')
  assert.equal(e.two.comment, '-- 兩個不夠 --')
  assert.equal(e.three.comment, '')
  assert.equal(e.boxChar.comment, '')
  assert.equal(e.bar.comment, '')
  assert.equal(e.underDivider.comment, '真正的說明', '分隔線在說明上面：分隔線丟掉、說明留下')
})

test('缺口④半形句號後面不是空白或行尾就不算句子結尾（foo.bar、版本號 1.2.3 不能被切開）', () => {
  assert.equal(firstSentence(['用 foo.bar 取值，再 baz.qux() 回傳']), '用 foo.bar 取值，再 baz.qux() 回傳')
  assert.equal(firstSentence(['版本 1.2.3 之後才有']), '版本 1.2.3 之後才有')
  assert.equal(firstSentence(['結束了. 第二句']), '結束了', '句號後面接空白才是結尾')
  assert.equal(firstSentence(['行尾的句號.']), '行尾的句號', '句號在行尾也是結尾')
})

test('缺口⑤`export { a as b }`：本名宣告上面沒註解時改看清單那一行上面的；兩邊都有以本名為準', () => {
  const e = indexOf([
    'function plainLocal() {}', '// 清單上面的說明', 'export { plainLocal as listed }', '',
    '// 本名上面的說明', 'function withLocal() {}', '// 清單上面的另一句', 'export { withLocal as both }',
  ])
  assert.equal(e.listed.comment, '清單上面的說明')
  assert.equal(e.both.comment, '本名上面的說明')
  assert.equal(e.listed.kind, 'list')
})

test('缺口⑥排序是碼位排序、不是語系排序：大寫在底線前、底線在小寫前（Windows 與 Linux 一樣）', () => {
  const root = makeRoot(Object.fromEntries(['ab', 'a_b', 'a', '_x', 'B'].map(n => [`${n}.mjs`, `export const N_${n} = 1\n`])))
  try {
    assert.deepEqual(buildIndex(root).map(e => e.file),
      ['ui/lib/B.mjs', 'ui/lib/_x.mjs', 'ui/lib/a.mjs', 'ui/lib/a_b.mjs', 'ui/lib/ab.mjs'])
  } finally { rmRoot(root) }
})

test('缺口⑦沒帶關鍵字就全部印出、不截斷（超過 40 筆也是，連 --limit 都不管）；有關鍵字才會截', () => {
  const root = makeRoot({ 'many.mjs': Array.from({ length: 45 }, (_, i) => `export const ITEM_${i} = ${i}`).join('\n') })
  try {
    const all = buildIndex(root)
    assert.equal(searchIndex(all, []).shown.length, 45)
    assert.equal(searchIndex(all, [], { limit: 5 }).shown.length, 45)
    const lines = formatResult(searchIndex(all, []), [], 'ui/lib').split('\n')
    assert.equal(lines.length, 45)
    assert.ok(lines.every(l => !l.startsWith('還有')), '沒有「還有幾筆沒印」那一行')
    const cli = spawnSync(process.execPath, [CLI, '--root', root], { encoding: 'utf8' })
    assert.equal(cli.status, 0)
    assert.equal(cli.stdout.trim().split('\n').length, 45, '命令列沒帶關鍵字也是全部')
    assert.equal(searchIndex(all, ['item']).shown.length, 40, '有關鍵字才截在 40 筆')
  } finally { rmRoot(root) }
})

test('#7116 也列出登記過的唯一出口，表上的和自己一個檔的都查', () => {
  const said = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: 'utf8' }).stdout.split('\n登記過的唯一出口')[1] ?? ''
  assert.match(said('沒有這種匯出', '唯一出口的登記', '--any'), /讀唯一出口的登記.*（docs\/唯一出口\/讀登記\.md）/)
  assert.match(said('依平台能力挑傳輸'), /（docs\/唯一出口\.md:\d+）/)
  assert.equal(said('沒有這種匯出'), '')
  assert.match(said('夥伴', '--limit', '3'), /還有 \d+ 個沒印/)
  assert.doesNotMatch(spawnSync(process.execPath, [CLI, '依平台能力挑傳輸'], { encoding: 'utf8' }).stdout, /可以新寫/)
  assert.match(formatOutlets([], ['docs/唯一出口/甲.md：寫錯了'], 40), /讀不懂，沒有搜到裡面：\n {2}docs\/唯一出口\/甲\.md/)
})

test('範本、開發紀律、唯一出口都寫了怎麼搜，而且寫的指令檔真的存在（改名搬家文件就跟著紅）', () => {
  const CMD = 'node app/test/tools/find-existing.mjs 關鍵字'
  for (const rel of ['.github/pull_request_template.md', 'docs/開發紀律.md', 'docs/唯一出口.md']) {
    const text = fs.readFileSync(path.join(APP, '..', rel), 'utf8')
    assert.ok(text.includes(CMD), `${rel} 要寫怎麼搜：${CMD}`)
  }
  assert.ok(fs.existsSync(path.join(APP, '..', 'app/test/tools/find-existing.mjs')))
})

test('真的 app/ui/lib：索引筆數等於同名匯出守門用的掃描結果（同一個掃描器，不會漂開）；每筆四個欄位都有', () => {
  const entries = buildIndex(APP, { prefix: 'app/' })
  const expected = walk(path.join(APP, 'ui/lib'), []).reduce((n, f) => n + exportedNames(fs.readFileSync(f, 'utf8')).size, 0)
  assert.equal(entries.length, expected)
  assert.ok(entries.length > 1000, `app/ui/lib 的匯出不該只有 ${entries.length} 個，掃描壞了？`)
  for (const e of entries) {
    assert.ok(e.name && e.kind && /^app\/ui\/lib\/.+\.(mjs|js)$/.test(e.file) && e.line >= 1, JSON.stringify(e))
    assert.ok(fs.existsSync(path.join(APP, '..', e.file)), `${e.file} 不存在`)
  }
  assert.ok(entries.some(e => e.comment), '至少有些匯出取得到註解')
})
