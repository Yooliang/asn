import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeNamedEntities } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 decodeNamedEntities 共用出口：原六支本地版實體表十四項全解', () => {
  assert.equal(decodeNamedEntities('&colon;&Tab;&NewLine;&hyphen;&sol;&semi;&equals;&lpar;&rpar;&amp;&quot;&apos;&lt;&gt;'), ':\t\n-/;=()&"\'<>')
  assert.equal(decodeNamedEntities('--radius-1&colon;9px'), '--radius-1:9px')
  assert.equal(decodeNamedEntities('--sp-2&Tab;&colon;9px'), '--sp-2\t:9px')
})

test('#5657 decodeNamedEntities 共用出口：實體表補齊 bsol／percnt／period／num／quest 與大寫變體', () => {
  assert.equal(decodeNamedEntities('&bsol;&percnt;&period;&num;&quest;'), '\\%.#?')
  assert.equal(decodeNamedEntities('&AMP;&LT;&GT;&QUOT;'), '&<>"')
})

test('#5657 decodeNamedEntities 共用出口：未知名稱、缺分號、原型名稱原樣保留', () => {
  assert.equal(decodeNamedEntities('&unknown;'), '&unknown;')
  assert.equal(decodeNamedEntities('&colon'), '&colon')
  assert.equal(decodeNamedEntities('&constructor;&toString;'), '&constructor;&toString;')
  assert.equal(decodeNamedEntities('plain'), 'plain')
})

test('#5657 decodeNamedEntities 已遷守門走共用出口、本地定義不再存在', () => {
  const names = guardsImporting('decodeNamedEntities', 'token-radius-scan-2105')
  assert.ok(names.length >= 6, `掃到 ${names.length} 支守門走共用 decodeNamedEntities，不該少於 6 支`)
  for (const own of ['decodeNamedEntities', 'NAMED_ENTITIES_2105']) assert.deepEqual(strayLocals(own), [], '守門不得再有本地 ' + own)
  for (const name of names) {
    const source = tokenGuards().get(name)
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bdecodeNamedEntities\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 decodeNamedEntities')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('decodeNamedEntities'), name + ' 匯入清單要有裸名 decodeNamedEntities、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('decodeNamedEntities') && banned.includes('NAMED_ENTITIES_2105'), name + ' 的 BANNED_NAMES 那行要釘住 decodeNamedEntities 與 NAMED_ENTITIES_2105')
    const rest = lines.filter(line => line !== importLine).join('\n')
    const bound = boundNames(lexJs(rest).tokens)
    assert.ok(!bound.has('decodeNamedEntities'), name + ' 不得在匯入行之外綁定 decodeNamedEntities')
    assert.ok(!bound.has('NAMED_ENTITIES_2105'), name + ' 不得再綁定 NAMED_ENTITIES_2105')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\rb\u2028c'), ['a', 'b', 'c'])
})
