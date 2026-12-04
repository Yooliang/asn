// 重複函式守門（#2479 清債，領隊 12-02 定；12-03 擴大）：逐位元組相同的頂層函式只准變少，不准長回來。
//   1. 同一支函式（Rust 的 column-0 `fn`、JS 的 column-0 `function`／多行 `const x = (…) => {`）出現在兩個以上的檔 → 要合成一份，別的檔 `use`／`import` 它；
//   2. 「只改了函式名」也逃不掉：宣告的名字換成 @ 之後內容相同、4 行以上、名字不同的，同樣要合成一份；
//   3. 「複製貼上再改幾個名字或字串」也逃不掉：識別字、字串、數字都抹掉後結構相同、8 行以上的，同樣算；
//   4. 現在還留著的重複記在 test/dup-fns-baseline.json（`groups`＝同名、`renamed`＝換名、`structural`＝結構相同；原因多半是「各檔自己的靜態變數或對照表」，函式本身不能搬走）；
//      清單只能縮：新增的重複、或舊的重複多一份，都算違規；
//   5. 合成之後清單要同步（只會往下改）：`ASN_GOLDEN_UPDATE=1 node --test test/tools/dup-fns-guard.test.mjs`。
// 掃描規則見 test/helpers/dup-fns-scan.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { duplicateGroups, renamedGroups, scanFunctions, structuralGroups } from '../helpers/dup-fns-scan.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BASELINE = path.join(ROOT, 'test', 'dup-fns-baseline.json')
const readBaseline = () => JSON.parse(fs.readFileSync(BASELINE, 'utf8'))

const label = g => g.name ?? g.names.join('／')
const show = g => `${label(g)}（${g.lines} 行，${g.files.length} 份）：${g.files.join('、')}`
const slim = g => ({ ...g, copies: g.files.length, files: g.files.map(f => f.replace(/:\d+$/, '')) })

/** 把這一次的掃描結果跟基準比：新增、變多、變少、已消失 */
function diff(now, base) {
  const fresh = [], grew = [], shrunk = []
  for (const [k, g] of Object.entries(now)) {
    if (!(k in base)) fresh.push(show(g))
    else if (g.files.length > base[k].copies) grew.push(`${show(g)}（原本 ${base[k].copies} 份）`)
    else if (g.files.length < base[k].copies) shrunk.push(k)
  }
  const gone = Object.keys(base).filter(k => !(k in now))
  return { fresh, grew, shrunk, gone }
}

function sync(now, base) {
  const next = {}
  for (const [k, g] of Object.entries(now)) if (k in base && g.files.length <= base[k].copies) next[k] = slim(g)
  return next
}

function check(section, scan) {
  const now = scan(ROOT)
  const all = readBaseline()
  const base = all[section] ?? {}
  if (process.env.ASN_GOLDEN_UPDATE === '1') {
    fs.writeFileSync(BASELINE, JSON.stringify({ ...all, [section]: sync(now, base) }, null, 2) + '\n')
    return
  }
  const { fresh, grew, shrunk, gone } = diff(now, base)
  assert.deepEqual(
    { 新增的重複函式: fresh, 變多的重複函式: grew },
    { 新增的重複函式: [], 變多的重複函式: [] },
    '同一支函式在好幾個檔各寫一份（含「只改了函式名」的）：請合成一份（放在最合適的那個檔，別的檔 use／import 它），不要再複製一份。',
  )
  assert.deepEqual(
    { 減少了要更新清單: shrunk, 已經合成了要從清單拿掉: gone },
    { 減少了要更新清單: [], 已經合成了要從清單拿掉: [] },
    '做得好，重複的函式變少了。跑 `ASN_GOLDEN_UPDATE=1 node --test test/tools/dup-fns-guard.test.mjs` 把清單同步（只會往下改）。',
  )
}

test('重複函式：逐位元組相同的函式只准變少', () => check('groups', duplicateGroups))

test('重複函式：換了名字也一樣的函式只准變少', () => check('renamed', renamedGroups))

test('重複函式：結構相同（改了名字或字串的複製貼上）的函式只准變少', () => check('structural', structuralGroups))

test('重複函式清單：每一筆都真的有兩份以上', () => {
  const all = readBaseline()
  for (const section of ['groups', 'renamed', 'structural']) {
    for (const [k, g] of Object.entries(all[section] ?? {})) assert.ok(g.copies >= 2, `${section}／${k} 只有 ${g.copies} 份，不該在清單裡`)
  }
})

test('重複函式掃描器沒瞎：Rust 與 JS 都掃得到夠多函式，而且分得出相同與不同', () => {
  const all = scanFunctions(ROOT)
  assert.ok(all.filter(f => f.lang === 'rs').length > 1000, '掃到的 Rust 函式太少，掃描規則可能壞了')
  assert.ok(all.filter(f => f.lang === 'js').length > 300, '掃到的 JS 函式太少，掃描規則可能壞了')
  const names = new Set(all.map(f => f.name))
  for (const must of ['now_ms', 'is_uuid', 'errorText']) assert.ok(names.has(must), `掃不到 ${must}`)
  // 多行箭頭函式（`const x = (…) => {`）也要掃得到：腳本（test/smoke）底下有一堆
  assert.ok(all.some(f => f.lang === 'js' && f.rel.startsWith('test/smoke/') && /=> \{\s*$/.test(f.body.split('\n')[0])), '掃不到多行的 const 箭頭函式，JS_ARROW 規則可能壞了')
  // 已知的「同名但內容不同」不能被當成重複：errorText 在兩個檔各有自己的對照表（內容相同的那組才算）
  const same = Object.keys(duplicateGroups(ROOT)).filter(k => k.startsWith('rs:now_ms:'))
  assert.deepEqual(same, [], 'now_ms 已經合成一份（heartbeat::now_ms），不該再有逐位元組相同的副本')
})

test('換名比對沒瞎：只差名字的兩支函式會被抓到，名字相同的不算換名', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-fns-'))
  try {
    fs.mkdirSync(path.join(dir, 'ui'), { recursive: true })
    const body = name => `export function ${name}(a) {\n  const x = a + 1\n  const y = x * 2\n  return y\n}\n`
    fs.writeFileSync(path.join(dir, 'ui', 'a.mjs'), body('foo'))
    fs.writeFileSync(path.join(dir, 'ui', 'b.mjs'), body('bar'))
    fs.writeFileSync(path.join(dir, 'ui', 'c.mjs'), body('foo'))
    const r = renamedGroups(dir)
    assert.equal(Object.keys(r).length, 1, '三支只差名字的函式應該是一組')
    const g = Object.values(r)[0]
    assert.deepEqual(g.names, ['bar', 'foo'])
    assert.equal(g.files.length, 3)
    // 結構相同：識別字、字串、數字不同也算（8 行以上）
    const long = (name, v, s, n) => `export function ${name}(${v}) {\n  const t = ${v} + ${n}\n  if (t > ${n}) {\n    console.log('${s}')\n  }\n  for (const k of [1, 2]) {\n    ${v}.push(k)\n  }\n  return t\n}\n`
    fs.writeFileSync(path.join(dir, 'ui', 'd.mjs'), long('alpha', 'xs', '甲', 3))
    fs.writeFileSync(path.join(dir, 'ui', 'e.mjs'), long('beta', 'ys', '乙', 9))
    const sg = Object.values(structuralGroups(dir)).filter(x => x.names.includes('alpha'))
    assert.equal(sg.length, 1, '只差名字、字串與數字的兩支長函式應該是一組結構相同')
    assert.deepEqual(sg[0].names, ['alpha', 'beta'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
