import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boundNames, boundText, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 boundText 共用出口：真碼位置與原文逐字相符才判有，與原本地版等價', () => {
  assert.ok(boundText("var link = document.getElementById('skin-aero-x')", /var link = document\.getElementById\(/, "var link = document.getElementById('skin-aero-"))
  assert.ok(boundText("const s = 'x'; go('y')", /go\(/, "go('y')"))
})

test('#5657 boundText 共用出口：字串與註解內的假碼、原文不逐字相符都不判有', () => {
  assert.ok(!boundText('const s = "go(\'y\')"', /go\(/, "go('y')"))
  assert.ok(!boundText("// go('y')\nconst a = 1", /go\(/, "go('y')"))
  assert.ok(!boundText("go('z')", /go\(/, "go('y')"))
  assert.ok(!boundText('const a = 1', /go\(/, "go('y')"))
})

test('#5657 boundText 已遷守門走共用出口、本地定義不再存在', () => {
  const migrated = guardsImporting('boundText', 'js-import-guard-2105')
  assert.ok(migrated.length >= 3, `掃到 ${migrated.length} 支守門走共用 boundText，不該少於 3 支`)
  assert.deepEqual(strayLocals('boundText'), [], '守門不得再有本地 boundText')
  for (const name of migrated) {
    const source = tokenGuards().get(name)
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bboundText\b[^}]*\} from '\.\.\/helpers\/js-import-guard-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 js-import-guard 匯入 boundText')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('boundText'), name + ' 匯入清單要有裸名 boundText、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('boundText'), name + ' 的 BANNED_NAMES 那行要釘住 boundText')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('boundText'), name + ' 不得在匯入行之外綁定 boundText')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
