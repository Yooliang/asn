import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BTN_CLASSES, countBtnLines, scanBtnUi, compareBtnCounts, raisedAgainst, lowerOnly, serializeBtnGolden } from '../helpers/btn-classes-scan.mjs'
import { resolveBaseRef, existsAt, showAt } from '../helpers/pr-base.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const GOLDEN = path.join(root, 'test', 'golden', 'btn-classes.json')
const GOLDEN_GIT = 'app/test/golden/btn-classes.json'
const MSG = '文字操作鈕要用共用按鈕 AsnButton（見畫面規範第三節與唯一出口）；舊的 aero-btn、m-btn、gs-btn 只准減少'
const LIST = 'ui/pages/list/list.html'
const MOBILE = 'ui/pages/m/m.html'

const readGolden = () => JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))
const scan = scanBtnUi(root)

if (process.env.ASN_GOLDEN_UPDATE === '1') {
  const g = readGolden()
  const text = serializeBtnGolden({ note: g.note, files: lowerOnly(g.files, scan.byFile) })
  if (text !== fs.readFileSync(GOLDEN, 'utf8').replace(/\r\n/g, '\n')) fs.writeFileSync(GOLDEN, text)
}

const golden = readGolden()
const total = files => Object.values(files).reduce((a, counts) => a + Object.values(counts).reduce((x, y) => x + y, 0), 0)

test('#2105 前提：真的掃到 list.html 與 m.html，基準總數大於 0 且每個檔都記著合法的 class（否則守門是空的）', () => {
  assert.ok(scan.files.length > 50, `只掃到 ${scan.files.length} 個檔案`)
  assert.ok(scan.files.includes(LIST), '沒掃到 list.html')
  assert.ok(scan.files.includes(MOBILE), '沒掃到 m.html')
  assert.ok(total(golden.files) > 0, '基準是空的')
  assert.ok(total(scan.byFile) > 0, '實際掃不到任何舊按鈕 class')
  assert.ok(golden.files[LIST]?.['aero-btn'] > 0 && golden.files[MOBILE]?.['m-btn'] > 0, '基準裡 list.html 的 aero-btn、m.html 的 m-btn 要有')
  assert.deepEqual(Object.keys(golden.files), Object.keys(golden.files).sort(), '基準要排序')
  for (const [f, counts] of Object.entries(golden.files)) {
    for (const [c, n] of Object.entries(counts)) assert.ok(BTN_CLASSES.includes(c) && Number.isInteger(n) && n > 0, `${f} 的 ${c} 記錄不合法`)
  }
})

test('#2105 棘輪：任何檔的舊按鈕 class 行數不准高於基準，新檔也不准出現', () => {
  const { grew, spread } = compareBtnCounts(golden.files, scan.byFile)
  assert.deepEqual(spread, [], `舊按鈕 class 不准出現在新的檔或新的 class。${MSG}`)
  assert.deepEqual(grew, [], `行數增加了。${MSG}`)
})

test('#2105 棘輪：搬走了就要降基準（基準高於實際＝紅）', () => {
  const { lowered } = compareBtnCounts(golden.files, scan.byFile)
  assert.deepEqual(lowered, [], '這些檔的舊按鈕 class 已經減少，請降低 test/golden/btn-classes.json（ASN_GOLDEN_UPDATE=1 node --test test/ui/btn-classes-ratchet.test.mjs 會代降）')
})

test('#2105 基準檔只准降：每個檔每個 class 的數字不得高於 PR base（或本機 origin/main）上的基準', t => {
  const { ref, skip } = resolveBaseRef(root)
  if (skip) { t.skip(skip); return }
  if (!existsAt(root, ref, GOLDEN_GIT)) { t.skip(`${ref} 上還沒有基準檔（第一次加入）`); return }
  const main = JSON.parse(showAt(root, ref, GOLDEN_GIT))
  assert.deepEqual(raisedAgainst(main.files, golden.files), [], `基準檔只准降，不准升、不准新增檔（${MSG}）`)
})

test('#2105 計數規則：一行算一次、整個 class 名才算、檔內不同 class 各算各的', () => {
  assert.deepEqual(countBtnLines('<button class="aero-btn aero-btn-x">a</button>'), { 'aero-btn': 1 })
  assert.deepEqual(countBtnLines('<i class="aero-btn"></i><i class="aero-btn"></i>'), { 'aero-btn': 1 })
  assert.deepEqual(countBtnLines('<i class="aero-btn"></i>\n<i class="aero-btn"></i>'), { 'aero-btn': 2 })
  assert.deepEqual(countBtnLines('<i class="room-btn x-m-btn aero-btnx">'), {})
  assert.deepEqual(countBtnLines(`el.className = 'm-btn m-btn-big'\n.gs-btn:hover{}`), { 'm-btn': 1, 'gs-btn': 1 })
  assert.deepEqual(countBtnLines('<i class="abtn mbtn icon-btn tab-btn">'), {})
})

test('#2105 比對邏輯：增加、新檔、減少各自抓得到；沒變是綠', () => {
  const base = { 'a.html': { 'aero-btn': 2 }, 'b.mjs': { 'm-btn': 1 } }
  assert.deepEqual(compareBtnCounts(base, base), { grew: [], spread: [], lowered: [] })
  assert.deepEqual(compareBtnCounts(base, { ...base, 'a.html': { 'aero-btn': 3 } }).grew, ['aero-btn（a.html）2 → 3 行'])
  assert.deepEqual(compareBtnCounts(base, { ...base, 'c.mjs': { 'm-btn': 1 } }).spread, ['m-btn（c.mjs）1 行'])
  assert.deepEqual(compareBtnCounts(base, { ...base, 'a.html': { 'aero-btn': 2, 'm-btn': 1 } }).spread, ['m-btn（a.html）1 行'])
  assert.deepEqual(compareBtnCounts(base, { 'a.html': { 'aero-btn': 1 } }).lowered, ['aero-btn（a.html）2 → 1 行', 'm-btn（b.mjs）1 → 0 行'])
  assert.deepEqual(raisedAgainst(base, { 'a.html': { 'aero-btn': 3 }, 'z.html': { 'gs-btn': 1 } }), ['aero-btn（a.html）2 → 3 行', 'gs-btn（z.html）0 → 1 行'])
  assert.deepEqual(lowerOnly(base, { 'a.html': { 'aero-btn': 1 } }), { 'a.html': { 'aero-btn': 1 } })
})
