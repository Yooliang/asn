// 守門（asn#3219）：測試不准把「畫面元素」直接交給 assert.equal／deepEqual 之類比對。
// 斷言一失敗，node 會把元素連同整棵 happy-dom 畫面樹遞迴印出來，一個失敗案例吃數十 GB 記憶體（#3217：工作機虛擬記憶體耗盡）。
// 「沒有這個元素」改用 helpers/render.mjs 的 assertNoEl；「有」用 assert.ok(元素, 說明)；要比內容就先取文字或屬性再比。
// 掃描器在 helpers/dom-assert-scan.mjs；這裡先證明它抓得到、不誤判，再掃整個 app/test，數量必須是 0（不是「只准減少」）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanDomAsserts, isElementExpr, readArgs } from '../helpers/dom-assert-scan.mjs'
import { assertNoEl } from '../helpers/render.mjs'

const TEST_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
// 這兩支檔案裡有「壞寫法的樣本字串」，掃描時略過
const SELF = new Set(['helpers/dom-assert-scan.mjs', 'ui/dom-assert-guard-3219.test.mjs'])

const SKIP_DIRS = new Set(['node_modules'])
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  if (SKIP_DIRS.has(e.name)) return []
  const p = path.join(dir, e.name)
  return e.isDirectory() ? walk(p) : e.name.endsWith('.mjs') ? [p] : []
})
const rel = p => path.relative(TEST_DIR, p).split(path.sep).join('/')

test('掃描器：把元素交給比對的寫法抓得到（各種比對函式、有沒有說明、兩個元素互比）', () => {
  const bad = [
    "assert.equal(m.find('.x'), null)",
    "assert.equal(m.find('.x'), undefined, '說明')",
    "assert.strictEqual(bar(m).querySelector('button'), null)",
    "assert.notEqual(m.find('.x'), null)",
    "assert.deepEqual(el.closest('.card'), null)",
    "assert.equal(m.find('.a').parentElement, m.find('.b'), '同一塊')",
    "assert.equal(s.m.find(s.other), null)",
    "assert.equal(m.find(layout === 'stack' ? '.is-split' : '.is-stack'), null)",
    "assert.equal(\n  m.find('.x'),\n  null,\n)",
    "assert.equal(m.findByText('確定'), null)",
    "assert.deepEqual(m.findAll('.usage-bar button').filter(b => !b.closest('.usage-pop')), [], '條上沒有任何鈕')",
    "assert.deepEqual(m.findAll('li'), [])",
    "assert.deepEqual(box.querySelectorAll('button'), [])",
  ]
  for (const s of bad) assert.equal(scanDomAsserts(s).length, 1, `要抓到：${s}`)
  assert.equal(scanDomAsserts(bad.join('\n')).length, bad.length, '一行一個、各自計一次')
  assert.equal(scanDomAsserts(`const a = 1\n\nassert.equal(m.find('.x'), null)`)[0].line, 3, '行號從 1 起算')
})

test('掃描器：比的是字串、數字、布林、資料的不算（不能誤判）', () => {
  const fine = [
    "assert.equal(m.find('.x').textContent, '好')",
    "assert.equal(m.find('input').getAttribute('type'), null)",
    "assert.equal(m.find('.x').getAttribute('aria-disabled'), 'false')",
    "assert.equal(m.findAll('li').length, 3)",
    "assert.deepEqual(m.findAll('li').map(e => e.textContent), ['a', 'b'])",
    "assert.deepEqual(m.findAll('button').filter(b => !b.closest('.x')).map(b => b.className), [])",
    "assert.equal(!!m.find('.x'), false)",
    "assert.equal(typeof m.find('.x'), 'undefined')",
    "assert.equal(rows.find(r => r.key === 'a').go, null)",
    "assert.equal(rows.find(r => r.key === 'b'), undefined)",
    "assert.equal(tree.find(function (d) { return d.key === 'x' }), undefined)",
    "assert.deepEqual(find('fmtDuration'), [])",
    "assert.ok(m.find('.x'), '有這個元素')",
    "assert.ok(!m.find('.x'), '沒有這個元素')",
    "assertNoEl(m, '.x')",
    "assert.match(m.find('.x').textContent, /好/)",
    "assert.equal(a, b, \"assert.equal(m.find('.x'), null) 寫在說明字串裡\")",
  ]
  for (const s of fine) assert.deepEqual(scanDomAsserts(s), [], `不該抓：${s}`)
})

test('掃描器的零件：切參數只切頂層逗號，字串與括號裡的逗號不算', () => {
  assert.deepEqual(readArgs("assert.equal(f(a, b), 'x, y', [1, 2])", 12).args.map(s => s.trim()), ['f(a, b)', "'x, y'", '[1, 2]'])
  assert.equal(isElementExpr("m.find('.a, .b')"), true)
  assert.equal(isElementExpr("m.find(sel => sel.ok)"), false)
  assert.equal(isElementExpr("find('x')"), false, '單獨的 find 函式不是元素查詢')
})

test('整個 app/test 沒有任何把元素交給斷言比對的寫法（要是紅了：改用 assertNoEl／assert.ok）', () => {
  const found = []
  for (const f of walk(TEST_DIR)) {
    if (SELF.has(rel(f))) continue
    for (const h of scanDomAsserts(fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'))) found.push(`${rel(f)}:${h.line}  ${h.text}`)
  }
  assert.ok(found.length === 0, `有 ${found.length} 處把元素交給斷言比對（失敗時會印出整棵畫面樹）：\n${found.slice(0, 20).join('\n')}`)
})

test('assertNoEl：沒有就過；有的話失敗訊息只有說明、選擇器與標籤名，不印元素', () => {
  // 假的「很大、還互相指來指去」的元素：萬一被拿去印，訊息會又長又含這個標記
  const el = { tagName: 'DIV', huge: 'SHOULD-NOT-BE-PRINTED'.repeat(1000) }
  el.self = el
  const rootWithFind = { find: sel => (sel === '.here' ? el : null) }
  const rootElement = { querySelector: sel => (sel === '.here' ? el : null) }
  for (const root of [rootWithFind, rootElement]) {
    assertNoEl(root, '.gone')
    assertNoEl(root, '.gone', '這個說明不會出現')
    assert.throws(() => assertNoEl(root, '.here', '沒有數字就沒有明細浮層'), e => {
      assert.equal(e.name, 'AssertionError')
      assert.match(e.message, /沒有數字就沒有明細浮層：不該有「\.here」，但畫面上找到了 <div>/)
      assert.ok(e.message.length < 200, `訊息很短：${e.message.length}`)
      assert.ok(!e.message.includes('SHOULD-NOT-BE-PRINTED'))
      assert.equal(e.actual, undefined, '沒有把元素放進 actual／expected（node 會拿它們去印差異）')
      assert.equal(e.expected, undefined)
      return true
    })
  }
  assert.throws(() => assertNoEl(rootWithFind, '.here'), /^AssertionError.*不該有「\.here」/)
})
