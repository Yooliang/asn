import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boundNames, lexJs, stripCodeComments, stripHtmlComments, stripJsComments } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

test('#5657 stripJsComments 共用出口：註解換成等長空白、字串內的假註解不動', () => {
  assert.equal(stripJsComments('a=1 // hi\nb=/*x*/2'), 'a=1      \nb=     2')
  assert.equal(stripJsComments('s="//not" /*c*/'), 's="//not"      ')
  assert.equal(stripJsComments('a=1'), 'a=1')
})

test('#5657 stripHtmlComments／stripCodeComments 共用出口：HTML 註解拿掉、依開頭分派', () => {
  assert.equal(stripHtmlComments('<p><!--x-->hi</p>'), '<p> hi</p>')
  assert.equal(stripCodeComments('<p><!--x-->hi</p>', s => s), '<p> hi</p>')
  assert.equal(stripCodeComments('a=1//x'), 'a=1   ')
})

const checkMigrated = (sym, least, localOk) => {
  const names = guardsImporting(sym, 'js-import-guard-2105')
  assert.ok(names.length >= least, `掃到 ${names.length} 支守門走共用 ${sym}，不該少於 ${least} 支`)
  assert.deepEqual(strayLocals(sym, localOk), [], '不在准許名單裡的守門不得再有本地 ' + sym)
  for (const name of names) {
    const source = tokenGuards().get(name)
    const lines = source.split('\n')
    const importLine = lines.find(line => new RegExp(`^import \\{[^}]*\\b${sym}\\b[^}]*\\} from '\\.\\./helpers/js-import-guard-2105\\.mjs'$`).test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 js-import-guard 匯入 ' + sym)
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes(sym), name + ' 的 BANNED_NAMES 那行要釘住 ' + sym)
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has(sym), name + ' 不得在匯入行之外綁定 ' + sym)
  }
}

test('#5657 stripCodeComments 已遷守門走共用出口、本地定義不再存在', () => {
  checkMigrated('stripCodeComments', 27, ['token-spacing-voice-screen-2105'])
})

test('#5657 stripHtmlComments 已遷守門走共用出口、本地定義不再存在', () => {
  checkMigrated('stripHtmlComments', 16, ['token-radius-site-official-sub-2105'])
})

test('#5657 stripJsComments 已遷守門走共用出口、本地定義不再存在', () => {
  checkMigrated('stripJsComments', 10, [])
})
