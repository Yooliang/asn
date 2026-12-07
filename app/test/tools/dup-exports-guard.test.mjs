// 同名匯出守門（#2773 第 1 項，領隊 12-07 點頭）：app/ui 底下，同一個名字不准在兩個以上的檔都 export，現有的只准變少、不准長回來。
//   1. 為什麼：dup-fns-guard 只抓「整支函式一模一樣」，同名但內容不同的（fmtTokens 在兩個檔各一份、行為不同）與常數（POLL_MS、NAME_MAX…）
//      都過得了關；同一個名字兩份，搜名字的人找到哪一份都可能是錯的，要改規則時漏改另一份。
//   2. 現在還留著的重複記在 test/dup-exports-baseline.json（名字 → 份數與檔案）；清單只能縮：新增的名字、或舊的名字多一個檔，都算違規。
//   3. 違規了怎麼辦：這個名字已經有人 export，要用就 import 它；兩邊意思不同就改一個名字；真的要兩份（各檔自己的對照表）請在 PR 說明寫為什麼，
//      並由領隊同意後才能放進清單（`ASN_GOLDEN_UPDATE=1` 只會把清單往下改，不會替你加新的）。
//   4. 合成之後清單要同步（只會往下改）：`ASN_GOLDEN_UPDATE=1 node --test test/tools/dup-exports-guard.test.mjs`。
// 掃描規則見 test/helpers/dup-exports-scan.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { diffExports, duplicateExports, exportedNames, syncExports } from '../helpers/dup-exports-scan.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BASELINE = path.join(ROOT, 'test', 'dup-exports-baseline.json')
const readBaseline = () => JSON.parse(fs.readFileSync(BASELINE, 'utf8'))

test('同名匯出：同一個名字在兩個以上的檔都 export 的，只准變少', () => {
  const now = duplicateExports(ROOT)
  if (process.env.ASN_GOLDEN_UPDATE === '1') {
    // 清單檔還不存在（第一次建立）才整份寫入現況；之後一律只往下改
    fs.writeFileSync(BASELINE, JSON.stringify(fs.existsSync(BASELINE) ? syncExports(now, readBaseline()) : now, null, 2) + '\n')
    return
  }
  const base = readBaseline()
  const { fresh, grew, shrunk, gone } = diffExports(now, base)
  assert.deepEqual(
    { 新增的同名匯出: fresh, 變多的同名匯出: grew },
    { 新增的同名匯出: [], 變多的同名匯出: [] },
    '同一個名字在好幾個檔都 export：已經有人 export 的就 import 它；兩邊意思不同請改一個名字；真的要兩份請在 PR 說明寫為什麼、由領隊同意。',
  )
  assert.deepEqual(
    { 減少了要更新清單: shrunk, 已經合成了要從清單拿掉: gone },
    { 減少了要更新清單: [], 已經合成了要從清單拿掉: [] },
    '做得好，同名匯出變少了。跑 `ASN_GOLDEN_UPDATE=1 node --test test/tools/dup-exports-guard.test.mjs` 把清單同步（只會往下改）。',
  )
})

test('同名匯出清單：每一筆都真的有兩份以上，份數與檔案對得上', () => {
  for (const [n, g] of Object.entries(readBaseline())) {
    assert.ok(g.copies >= 2, `${n} 只有 ${g.copies} 份，不該在清單裡`)
    assert.equal(g.files.length, g.copies, `${n} 的份數與檔案數對不上`)
  }
})

test('同名匯出掃描器沒瞎：掃得到夠多模組，已知的 fmtTokens 兩份抓得到', () => {
  const now = duplicateExports(ROOT)
  assert.ok(now.scanned > 200, `掃到的檔太少（${now.scanned}），掃描規則可能壞了`)
  assert.ok(now.fmtTokens && now.fmtTokens.copies >= 2, '已知同名的 fmtTokens 沒被抓到')
  assert.ok(now.fmtTokens.files.every(f => f.startsWith('ui/')), '路徑要是相對 app 的 ui/…')
})

test('掃描規則：宣告與具名清單算；轉手匯出、default、星號、沒有名字的不算；別名才是對外的名字', () => {
  const text = [
    'export function a() {}', 'export async function b() {}', 'export function* c() {}',
    'export const d = 1', 'export let e = 2', 'export class F {}',
    'export { g, h as i }', "export { j } from './x.mjs'", "export * from './y.mjs'",
    'export default function () {}', 'export const { k, l } = obj',
    '  export function indented() {}', '// export function commented() {}',
  ].join('\r\n')
  assert.deepEqual([...exportedNames(text)].sort(), ['F', 'a', 'b', 'c', 'd', 'e', 'g', 'i'])
  assert.deepEqual([...exportedNames('export {\n  m,\n  n as o,\n}\n')].sort(), ['m', 'o'], '多行清單也要抓得到')
  assert.deepEqual([...exportedNames("export { p as default, q }\nexport { r as default } from './z.mjs'\n")].sort(), ['q'], '別名叫 default 的不算名字')
})

const names = text => [...exportedNames(text)].sort()

test('掃描規則：export const 用逗號一次宣告好幾個，每個名字都算（只切最外層的逗號）', () => {
  // 真實寫法（mobile.mjs）：一行宣告六個常數，SWIPE_RATIO 排在第三個
  assert.deepEqual(names('export const EDGE_PX = 24, LOCK_PX = 14, SWIPE_RATIO = 2, COMMIT_FRAC = 0.22\n'), ['COMMIT_FRAC', 'EDGE_PX', 'LOCK_PX', 'SWIPE_RATIO'])
  assert.deepEqual(names('export let a = 1, b = 2\nexport var c = 3, d = 4\n'), ['a', 'b', 'c', 'd'], 'let、var 也一樣')
  // 括號、中括號、大括號裡的逗號不切：陣列、函式呼叫、物件、箭頭函式的參數
  assert.deepEqual(names('export const A = [1, B_IN_ARRAY, 3], C = f(1, D_IN_CALL, 2), E = { k: 1, F_IN_OBJ: 2 }, G = (x, H_IN_ARGS) => x\n'), ['A', 'C', 'E', 'G'])
  // 字串、樣板字串（含 ${} 裡的字串與逗號）、正規表示式、註解裡的逗號與引號不切
  assert.deepEqual(names("export const S = 'x, NOT_A_NAME = 1', T = \"y, NOT_B = 2\", U = 3\n"), ['S', 'T', 'U'])
  assert.deepEqual(names('export const V = `a, NOT_C = 1 ${f(1, "b, NOT_D")} ${`x, NOT_E`}`, W = 2\n'), ['V', 'W'])
  assert.deepEqual(names("export const R = /[,']/g, X = 1\n"), ['R', 'X'], '正規表示式裡有逗號與單引號')
  assert.deepEqual(names("export const Y = 10 / 2, Z = 4 / 2\n"), ['Y', 'Z'], '除號不是正規表示式的開頭')
  assert.deepEqual(names('export const C1 = 1, /* NOT_F, */ C2 = 2, // NOT_G, NOT_H = 1\n  C3 = 3\n'), ['C1', 'C2', 'C3'])
  // 多行：逗號結尾接著下一行、逗號開頭、物件跨好幾行
  assert.deepEqual(names('export const M1 = 1,\n  M2 = 2,\n  M3 = {\n    k: 1, NOT_I: 2,\n  },\n  M4 = [\n    1, 2,\n  ]\n'), ['M1', 'M2', 'M3', 'M4'])
  assert.deepEqual(names('export const L1 = 1\n  , L2 = 2\n'), ['L1', 'L2'], '逗號放在下一行開頭')
  assert.deepEqual(names('export const N1 = cond\n  ? 1\n  : 2, N2 = 3\n'), ['N1', 'N2'], '三元運算子跨行')
  // 語句在哪裡結束：沒寫分號的寫法下，後面的 const（沒有 export）不能被算進來
  assert.deepEqual(names('export const O1 = 1\nconst NOT_J = 1, NOT_K = 2\nexport const O2 = 3\n'), ['O1', 'O2'])
  assert.deepEqual(names('export const P1 = 1;   const NOT_L = 1, NOT_M = 2\n'), ['P1'], '分號結尾也停')
  assert.deepEqual(names('export const f1 = () => {\n  const NOT_N = 1, NOT_O = 2\n  return NOT_N\n}\nconst NOT_P = 1, NOT_Q = 2\n'), ['f1'], '函式本體裡與後面的宣告不算')
  // 逗號後面是解構：沒有單一名字，不算
  assert.deepEqual(names('export const D1 = 1, { NOT_R } = obj, D2 = 2, [NOT_S] = arr\n'), ['D1', 'D2'])
})

test('同名匯出清單只往下改：份數變多、新名字都不准替它進清單', () => {
  const g = (n, ...files) => ({ copies: n, files })
  assert.deepEqual(syncExports({ X: g(3, 'a', 'b', 'c') }, { X: g(2, 'a', 'b') }), {}, '份數變多：不准放行')
  assert.deepEqual(syncExports({ Y: g(2, 'a', 'b') }, {}), {}, '新名字：不准替它進清單')
  assert.deepEqual(syncExports({ Z: g(2, 'a', 'c') }, { Z: g(3, 'a', 'b', 'c') }), { Z: g(2, 'a', 'c') }, '變少：內容換成現況')
  assert.deepEqual(syncExports({ W: g(2, 'a', 'b') }, { W: g(2, 'a', 'b'), GONE: g(2, 'c', 'd') }), { W: g(2, 'a', 'b') }, '已經消失的拿掉')
})

test('同名匯出：逗號多宣告抓得到真的重複；清單的名字用碼位排序，不依語系', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-exports-'))
  try {
    fs.mkdirSync(path.join(dir, 'ui', 'lib'), { recursive: true })
    const put = (f, text) => fs.writeFileSync(path.join(dir, 'ui', 'lib', f), text)
    // 一個檔寫單獨的 SWIPE_RATIO，另一個檔把它夾在逗號清單中間（#2773 一審發現的破口）
    put('photo.mjs', 'export const SWIPE_RATIO = 1\n')
    put('mobile.mjs', 'export const EDGE_PX = 24, LOCK_PX = 14, SWIPE_RATIO = 2, COMMIT_FRAC = 0.22\n')
    // 碼位順序：大寫 < 底線 < 小寫，`aB`（B=66）在 `a_b`（_=95）前面；localeCompare 會排成別的樣子
    for (const n of ['a_b', 'aB', '_x', 'Z']) { put(`${n}-1.mjs`, `export const ${n} = 1\n`); put(`${n}-2.mjs`, `export const ${n} = 2\n`) }
    const now = duplicateExports(dir)
    assert.equal(now.SWIPE_RATIO.copies, 2, '逗號清單裡的名字也要算進份數')
    assert.deepEqual(Object.keys(now), ['SWIPE_RATIO', 'Z', '_x', 'aB', 'a_b'], '名字用碼位排序（不依語系）')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('守門沒瞎：新增一個重複的匯出名字會紅，刪掉就綠；只是轉手匯出不算', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-exports-'))
  try {
    fs.mkdirSync(path.join(dir, 'ui', 'lib'), { recursive: true })
    const put = (f, text) => fs.writeFileSync(path.join(dir, 'ui', 'lib', f), text)
    put('a.mjs', 'export const POLL_MS = 1000\nexport function only() {}\n')
    put('b.mjs', 'export const POLL_MS = 2000\n')
    put('c.mjs', "export { POLL_MS } from './a.mjs'\n")   // 轉手匯出：不算第三份
    const base = {}
    let now = duplicateExports(dir)
    assert.deepEqual(Object.keys(now), ['POLL_MS'])
    assert.equal(now.POLL_MS.copies, 2, '轉手匯出不算份數')
    // 基準裡沒有它：新增的重複 → 紅
    assert.equal(diffExports(now, base).fresh.length, 1)
    // 記進基準之後，再多一個檔 export 同名 → 變多 → 紅
    const known = syncExports(now, now)
    put('d.mjs', 'export const POLL_MS = 3000\n')
    now = duplicateExports(dir)
    assert.equal(diffExports(now, known).grew.length, 1)
    // 刪掉那個重複：回到基準 → 綠（沒有新增、沒有變多）
    fs.rmSync(path.join(dir, 'ui', 'lib', 'd.mjs'))
    now = duplicateExports(dir)
    const d = diffExports(now, known)
    assert.deepEqual([d.fresh, d.grew, d.shrunk, d.gone], [[], [], [], []])
    // 合成一份：清單要同步（變少、然後消失）
    fs.rmSync(path.join(dir, 'ui', 'lib', 'b.mjs'))
    now = duplicateExports(dir)
    assert.deepEqual(diffExports(now, known).gone, ['POLL_MS'])
    assert.deepEqual(syncExports(now, known), {}, '同步後清單只往下改')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
