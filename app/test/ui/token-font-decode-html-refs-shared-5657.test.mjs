import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeHtmlRefs } from '../helpers/token-font-page-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const LOCAL_OK = ['token-font-style-settings-2105', 'token-font-style-shell-2105']

test('#5657 decodeHtmlRefs 共用出口：與四支守門原本地定義等價的解碼行為', () => {
  assert.equal(decodeHtmlRefs('--fs&hyphen;3&colon;99px'), '--fs-3:99px')
  assert.equal(decodeHtmlRefs('--fs&#45;3&#58;99px'), '--fs-3:99px')
  assert.equal(decodeHtmlRefs('--fs&#x2d;3'), '--fs-3')
  assert.equal(decodeHtmlRefs('--fs&bsol;2d 3'), '--fs\\2d 3')
  assert.equal(decodeHtmlRefs('aero%2ecss'), 'aero.css')
  assert.equal(decodeHtmlRefs('&sol;'), '/')
  assert.equal(decodeHtmlRefs('&amp'), '&')
  assert.equal(decodeHtmlRefs('&#0;'), '\uFFFD')
})

test('#5657 已遷 font 守門走共用 decodeHtmlRefs、本地定義不再存在', () => {
  const names = guardsImporting('decodeHtmlRefs', 'token-font-page-2105')
  assert.ok(names.length >= 15, `掃到 ${names.length} 支守門走共用 decodeHtmlRefs，不該少於 15 支`)
  for (const own of ['decodeHtmlRefs', 'ASCII_ENTITIES']) assert.deepEqual(strayLocals(own, LOCAL_OK), [], '不在准許名單裡的守門不得再有本地 ' + own)
  for (const name of names) {
    const source = tokenGuards().get(name)
    const lines = source.split(/\r?\n/)
    const importLine = lines.find(line => /^import \{[^}]*\bdecodeHtmlRefs\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-page 匯入 decodeHtmlRefs')
    assert.ok(importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim()).includes('decodeHtmlRefs'), name + ' 匯入清單要有裸名 decodeHtmlRefs、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('decodeHtmlRefs'), name + ' 的 BANNED_NAMES 那行要釘住 decodeHtmlRefs')
    assert.ok(banned.includes('ASCII_ENTITIES'), name + ' 的 BANNED_NAMES 那行要釘住 ASCII_ENTITIES')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('decodeHtmlRefs'), name + ' 不得在匯入行之外綁定 decodeHtmlRefs')
    assert.ok(!boundNames(lexJs(rest).tokens).has('ASCII_ENTITIES'), name + ' 不得在匯入行之外綁定 ASCII_ENTITIES')
  }
})
