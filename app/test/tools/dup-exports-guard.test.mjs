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
