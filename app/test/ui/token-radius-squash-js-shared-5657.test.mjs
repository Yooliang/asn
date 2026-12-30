import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeSquashJs } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs, stripLineComments } from '../helpers/js-import-guard-2105.mjs'
import { bannedLineOf, bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const FACTORY_LINES = ['const squashJs = makeSquashJs()', 'const squashJs = makeSquashJs(stripLineComments)']
const PINNED = { 'token-radius-aero-2105': 'const squashJs = makeSquashJs()', 'token-radius-choice-card-2105': 'const squashJs = makeSquashJs(stripLineComments)' }
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 radius makeSquashJs 共用工廠：抹區塊註解、去引號拼接與空白，與原本地版等價', () => {
  const squashJs = makeSquashJs()
  assert.equal(squashJs("el.style.setProperty('--radius-1','9px')"), 'el.style.setProperty(--radius-1,9px)')
  assert.equal(squashJs('a/*x*/b'), 'ab')
  assert.equal(squashJs('a/*x'), 'a/*x')
  assert.equal(squashJs("'--ra'+'dius-1'"), '--radius-1')
  assert.equal(squashJs('`--sp-${2}`'), '--sp-2')
  assert.equal(squashJs(' { --sp-2 : 8px } '), '--sp-2:8px')
})

test('#5657 radius makeSquashJs 共用工廠：內層 decodeRefsPlain 照舊解碼、不多解', () => {
  const squashJs = makeSquashJs()
  assert.equal(squashJs('%2d%2dradius%2d1'), '--radius-1')
  assert.equal(squashJs('&#45;&#45;radius-1'), '--radius-1')
  assert.equal(squashJs('&quot;--radius-1&quot;'), '&quot;--radius-1&quot;')
})

test('#5657 radius makeSquashJs 共用工廠：傳入 stripLineComments 的變體才抹行註解', () => {
  assert.equal(makeSquashJs()('// --radius-1\nx'), '//--radius-1x')
  assert.equal(makeSquashJs(stripLineComments)('// --radius-1\nx'), 'x')
  assert.equal(makeSquashJs(stripLineComments)('x // --sp-2\ny'), 'xy')
  assert.equal(makeSquashJs(stripLineComments)("el.style.setProperty('--radius-1','9px')"), 'el.style.setProperty(--radius-1,9px)')
})

test('#5657 radius squashJs 已遷守門走共用工廠、本地判定不再存在', () => {
  const importers = [...tokenGuards()].filter(([, source]) => splitLines(source).some(line => /^import \{[^}]*\bmakeSquashJs\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))).map(([name]) => name)
  const names = [...new Set([...guardsImporting('makeSquashJs', 'token-radius-scan-2105'), ...importers])].sort()
  assert.ok(names.length >= 2, `掃到 ${names.length} 支守門走共用 makeSquashJs，不該少於 2 支`)
  for (const pinned of Object.keys(PINNED)) assert.ok(names.includes(pinned), pinned + ' 原本就走共用工廠，不准掉出掃描清單')
  assert.deepEqual(strayLocals('makeSquashJs'), [], '守門不得再有本地 makeSquashJs')
  assert.deepEqual(strayLocals('squashJs', names), [], '沒走共用工廠的守門不得再有本地 squashJs')
  const expected = Object.fromEntries(names.map(name => [name, PINNED[name] ?? splitLines(tokenGuards().get(name)).find(line => FACTORY_LINES.includes(line))]))
  for (const name of names) {
    const source = tokenGuards().get(name)
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeSquashJs\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 makeSquashJs')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('makeSquashJs'), name + ' 匯入清單要有裸名 makeSquashJs、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bmakeSquashJs\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    assert.ok(bannedLineOf(source) >= 0, name + ' BANNED_NAMES 要是真宣告、不是註解或字串裡的同形行')
    const bannedIndex = bannedLineOf(source), banned = bannedNamesOf(source) ?? []
    assert.ok(banned.includes('makeSquashJs'), name + ' 的 BANNED_NAMES 那行要釘住 makeSquashJs')
    assert.equal(lines.filter(line => line === expected[name]).length, 1, name + ' squashJs 恰一行走共用工廠：' + expected[name])
    const rest = lines.filter(line => line !== importLine && line !== expected[name]).join('\n')
    const bound = boundNames(lexJs(rest).tokens)
    assert.ok(!bound.has('makeSquashJs'), name + ' 不得在匯入行與工廠行之外綁定 makeSquashJs')
    assert.ok(!bound.has('squashJs'), name + ' 不得在工廠行之外再綁定 squashJs')
    assert.ok(!/\bglobalThis\s*\.\s*(?:squashJs|makeSquashJs)\b/.test(lexJs(source).masked), name + ' 不得用 globalThis 把 squashJs／makeSquashJs 綁回來')
    const used = lines.filter((line, index) => line !== importLine && index !== bannedIndex && line !== expected[name]).join('\n')
    assert.ok(/\bsquashJs\s*\(/.test(lexJs(used).masked), name + ' 要實際呼叫裸名 squashJs、不是只建不用')
  }
})

test('#5657 CRLF 與 unicode 行分隔：守門檔切行不留殘字、匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\u2028b\u2029c\rd'), ['a', 'b', 'c', 'd'])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
