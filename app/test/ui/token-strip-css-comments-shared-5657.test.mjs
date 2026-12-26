import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripCssComments } from '../helpers/token-spacing-relogin-drawer-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedLineOf, bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 stripCssComments 共用出口：註解換成等長空白、字串內的假註解不動', () => {
  assert.equal(stripCssComments('.a{/*x*/color:red}'), '.a{     color:red}')
  assert.equal(stripCssComments('.a{color:red}/*c*/.b{}'), '.a{color:red}     .b{}')
  assert.equal(stripCssComments('.a{content:"/*"}'), '.a{content:"/*"}')
  assert.equal(stripCssComments(".a{content:'/*'}/*y*/"), ".a{content:'/*'}     ")
  assert.equal(stripCssComments('/*unclosed'), '          ')
  assert.equal(stripCssComments('.a{/* multi\nline */x:1}'), '.a{        \n       x:1}')
  assert.equal(stripCssComments('.a{content:"\\"/*"}/*y*/'), '.a{content:"\\"/*"}     ')
  assert.equal(stripCssComments('.a{x:1}'), '.a{x:1}')
})

test('#5657 已用守門走共用 stripCssComments、本地定義不再存在', () => {
  const names = guardsImporting('stripCssComments', 'token-spacing-relogin-drawer-scan-2105')
  assert.ok(names.length >= 11, `掃到 ${names.length} 支守門走共用 stripCssComments，不該少於 11 支`)
  assert.deepEqual(strayLocals('stripCssComments'), [], '守門不得再有本地 stripCssComments')
  for (const name of names) {
    const source = tokenGuards().get(name)
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bstripCssComments\b[^}]*\} from '\.\.\/helpers\/token-spacing-relogin-drawer-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 spacing scan helper 匯入 stripCssComments')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('stripCssComments'), name + ' 匯入清單要有裸名 stripCssComments、不准別名頂替')
    const maskedLines = splitLines(lexJs(source).masked)
    assert.ok(maskedLines.some(line => /^import \{[^}]*\bstripCssComments\b[^}]*\} from /.test(line)), name + ' 匯入要是真語句、不是註解或字串裡的同形行')
    const bannedIndex = bannedLineOf(source), banned = bannedNamesOf(source) ?? []
    assert.ok(banned.includes('stripCssComments'), name + ' 的 BANNED_NAMES 那行要釘住 stripCssComments')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('stripCssComments'), name + ' 不得在匯入行之外綁定 stripCssComments')
    const used = lines.filter((line, index) => line !== importLine && index !== bannedIndex).join('\n')
    assert.ok(/\bstripCssComments\b/.test(lexJs(used).masked), name + ' 要實際引用裸名 stripCssComments、不是只匯入不用')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
