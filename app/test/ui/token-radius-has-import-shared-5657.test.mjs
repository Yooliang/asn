import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasImport } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const splitLines = source => source.split(/\r?\n/)

test('#5657 hasImport 共用出口：真 @import（含跳脫與控制字元寫法）判有，與原本地版等價', () => {
  assert.equal(hasImport('@import "a.css";'), true)
  assert.equal(hasImport("@import url('b.css');"), true)
  assert.equal(hasImport(String.raw`@\69 mport "c.css";`), true)
  assert.equal(hasImport('@\x01import "d.css";'), true)
  assert.equal(hasImport('@IMPORT "e.css";'), true)
})

test('#5657 hasImport 共用出口：註解與字串內的假 @import、@important 這類近似字不判有', () => {
  assert.equal(hasImport('/* @import "x.css"; */'), false)
  assert.equal(hasImport('.a{content:"@import"}'), false)
  assert.equal(hasImport('@important "x.css";'), false)
  assert.equal(hasImport('@import-x "x.css";'), false)
  assert.equal(hasImport('.a{color:red}'), false)
})

test('#5657 radius hasImport 已遷守門走共用出口、本地定義不再存在', () => {
  const migrated = guardsImporting('hasImport', 'token-radius-scan-2105')
  assert.ok(migrated.length >= 16, `掃到 ${migrated.length} 支守門走共用 hasImport，不該少於 16 支`)
  assert.deepEqual(strayLocals('hasImport'), [], '守門不得再有本地 hasImport')
  for (const name of migrated) {
    const source = tokenGuards().get(name)
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bhasImport\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 hasImport')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('hasImport'), name + ' 匯入清單要有裸名 hasImport、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('hasImport'), name + ' 的 BANNED_NAMES 那行要釘住 hasImport')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('hasImport'), name + ' 不得在匯入行之外綁定 hasImport')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
