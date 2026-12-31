import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fontVarRefs } from '../helpers/token-font-page-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const splitLines = source => source.split(/\r?\n/)

test('#5657 fontVarRefs 共用出口：與各守門原本地定義逐字等價的引用判定', () => {
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs-2)}'), ['--fs-2'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--brand-size)}'), ['--brand-size'])
  assert.deepEqual(fontVarRefs('.a{font-size:var(--fs\\-3)}'), ['--fs-3'])
  assert.deepEqual(fontVarRefs('.a{font-size:xvar(--brand-size)}'), [])
  assert.deepEqual(fontVarRefs('.a{color:red}'), [])
})

test('#5657 已遷 font 守門走共用 fontVarRefs、本地定義不再存在', () => {
  const names = guardsImporting('fontVarRefs', 'token-font-page-2105')
  assert.ok(names.length >= 21, `掃到 ${names.length} 支守門走共用 fontVarRefs，不該少於 21 支`)
  assert.deepEqual(strayLocals('fontVarRefs'), [], '守門不得再有本地 fontVarRefs')
  for (const name of names) {
    const source = tokenGuards().get(name)
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bfontVarRefs\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-page 匯入 fontVarRefs')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('fontVarRefs'), name + ' 匯入清單要有裸名 fontVarRefs、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('fontVarRefs'), name + ' 的 BANNED_NAMES 那行要釘住 fontVarRefs')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('fontVarRefs'), name + ' 不得在匯入行之外綁定 fontVarRefs')
  }
})

test('#5657 CRLF：守門檔是 Windows CRLF 時切行不留 \\r，匯入行仍比得到', () => {
  assert.deepEqual(splitLines("import { x } from '../helpers/y.mjs'\r\nconst BANNED_NAMES = ['x']\r\n"), ["import { x } from '../helpers/y.mjs'", "const BANNED_NAMES = ['x']", ''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
})
