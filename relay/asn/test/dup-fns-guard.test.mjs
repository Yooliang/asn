// 重複函式守門（#2479 清債，領隊 12-02 定）：逐位元組相同的頂層函式只准變少，不准長回來。
//   1. 同一支函式（Rust 的 column-0 `fn`、JS 的 column-0 `function`）出現在兩個以上的檔 → 要合成一份，別的檔 `use`／`import` 它；
//   2. 現在還留著的重複記在 test/dup-fns-baseline.json（原因多半是「各檔自己的靜態變數或對照表」，函式本身不能搬走）；
//      清單只能縮：新增的重複、或舊的重複多一份，都算違規；
//   3. 合成之後清單要同步（只會往下改）：`ASN_GOLDEN_UPDATE=1 node --test test/dup-fns-guard.test.mjs`。
// 掃描規則見 test/helpers/dup-fns-scan.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { duplicateGroups, scanFunctions } from './helpers/dup-fns-scan.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE = path.join(ROOT, 'test', 'dup-fns-baseline.json')
const baseline = () => JSON.parse(fs.readFileSync(BASELINE, 'utf8')).groups

const show = (k, g) => `${g.name}（${g.lines} 行，${g.files.length} 份）：${g.files.join('、')}`

test('重複函式：逐位元組相同的函式只准變少', () => {
  const now = duplicateGroups(ROOT)
  const base = baseline()
  const fresh = []
  const grew = []
  const shrunk = []
  for (const [k, g] of Object.entries(now)) {
    if (!(k in base)) fresh.push(show(k, g))
    else if (g.files.length > base[k].copies) grew.push(`${show(k, g)}（原本 ${base[k].copies} 份）`)
    else if (g.files.length < base[k].copies) shrunk.push(k)
  }
  const gone = Object.keys(base).filter(k => !(k in now))

  if (process.env.ASN_GOLDEN_UPDATE === '1') {
    const next = {}
    for (const [k, g] of Object.entries(now)) {
      if (k in base && g.files.length <= base[k].copies) next[k] = { lang: g.lang, name: g.name, lines: g.lines, copies: g.files.length, files: g.files.map(f => f.replace(/:\d+$/, '')) }
    }
    fs.writeFileSync(BASELINE, JSON.stringify({ groups: next }, null, 2) + '\n')
  } else {
    assert.deepEqual(
      { 新增的重複函式: fresh, 變多的重複函式: grew },
      { 新增的重複函式: [], 變多的重複函式: [] },
      '同一支函式在好幾個檔各寫一份：請合成一份（放在最合適的那個檔，別的檔 use／import 它），不要再複製一份。',
    )
    assert.deepEqual(
      { 減少了要更新清單: shrunk, 已經合成了要從清單拿掉: gone },
      { 減少了要更新清單: [], 已經合成了要從清單拿掉: [] },
      '做得好，重複的函式變少了。跑 `ASN_GOLDEN_UPDATE=1 node --test test/dup-fns-guard.test.mjs` 把清單同步（只會往下改）。',
    )
  }
})

test('重複函式清單：每一筆都真的有兩份以上', () => {
  for (const [k, g] of Object.entries(baseline())) assert.ok(g.copies >= 2, `${k} 只有 ${g.copies} 份，不該在清單裡`)
})

test('重複函式掃描器沒瞎：Rust 與 JS 都掃得到夠多函式，而且分得出相同與不同', () => {
  const all = scanFunctions(ROOT)
  assert.ok(all.filter(f => f.lang === 'rs').length > 1000, '掃到的 Rust 函式太少，掃描規則可能壞了')
  assert.ok(all.filter(f => f.lang === 'js').length > 300, '掃到的 JS 函式太少，掃描規則可能壞了')
  const names = new Set(all.map(f => f.name))
  for (const must of ['now_ms', 'is_uuid', 'errorText']) assert.ok(names.has(must), `掃不到 ${must}`)
  // 已知的「同名但內容不同」不能被當成重複：errorText 在兩個檔各有自己的對照表（內容相同的那組才算）
  const same = Object.keys(duplicateGroups(ROOT)).filter(k => k.startsWith('rs:now_ms:'))
  assert.deepEqual(same, [], 'now_ms 已經合成一份（heartbeat::now_ms），不該再有逐位元組相同的副本')
})
