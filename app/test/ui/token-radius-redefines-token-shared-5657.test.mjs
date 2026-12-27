import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeRedefinesToken } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals, tokenGuards } from '../helpers/guard-scan-2105.mjs'

const LOCAL_OK = ['token-radius-aero-2105', 'token-radius-choice-card-2105', 'token-radius-kit-2105', 'token-radius-relogin-drawer-2105', 'token-radius-skin-common-2105', 'token-radius-style-settings-2105', 'token-radius-style-shell-2105', 'token-radius-voice-screen-2105']
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)

test('#5657 makeRedefinesToken 共用工廠：重定義 radius／spacing token 算、引用與註釋不算', () => {
  const redefinesToken = makeRedefinesToken(text => text)
  assert.equal(redefinesToken(':root{--radius-1:9px}'), true)
  assert.equal(redefinesToken('.x{--sp-3:1px}'), true)
  assert.equal(redefinesToken("el.setProperty('--radius-1','9px')"), true)
  assert.equal(redefinesToken('@property --sp-1 { syntax: "<length>" }'), true)
  assert.equal(redefinesToken('.x{color:var(--radius-1)}'), false)
  assert.equal(redefinesToken('/* --radius-1:9px */ .x{color:red}'), false)
  assert.equal(redefinesToken('.x{--radius-10:9px}'), false)
})

test('#5657 makeRedefinesToken 共用工廠：判定走傳入的 decodeRefs、不換弱版', () => {
  const encoded = 'TOKEN'
  assert.equal(makeRedefinesToken(text => text)(encoded), false)
  assert.equal(makeRedefinesToken(text => text.replace('TOKEN', '--radius-1:9px'))(encoded), true)
})

test('#5657 makeRedefinesToken 已遷 radius 守門走共用工廠、本地定義不再存在', () => {
  const migrated = guardsImporting('makeRedefinesToken', 'token-radius-scan-2105')
  assert.ok(migrated.length >= 3, `掃到 ${migrated.length} 支守門走共用 makeRedefinesToken，不該少於 3 支`)
  assert.deepEqual(strayLocals('makeRedefinesToken'), [], '守門不得再有本地 makeRedefinesToken')
  assert.deepEqual(strayLocals('redefinesToken', [...migrated, ...LOCAL_OK]), [], '沒走共用工廠、也不在 LOCAL_OK 裡的守門不得再有本地 redefinesToken')
  for (const name of migrated) {
    const source = tokenGuards().get(name)
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\bmakeRedefinesToken\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 makeRedefinesToken')
    const names = importLine.slice(importLine.indexOf('{') + 1, importLine.indexOf('}')).split(',').map(part => part.trim())
    assert.ok(names.includes('makeRedefinesToken'), name + ' 匯入清單要有裸名 makeRedefinesToken、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('makeRedefinesToken'), name + ' 的 BANNED_NAMES 那行要釘住 makeRedefinesToken')
    const factoryLines = lines.filter(line => line === 'const redefinesToken = makeRedefinesToken(decodeRefs)')
    assert.equal(factoryLines.length, 1, name + ' 只能用工廠建立一次 redefinesToken、且傳自己的 decodeRefs')
    const rest = lines.filter(line => line !== importLine && line !== factoryLines[0]).join('\n')
    const bound = boundNames(lexJs(rest).tokens)
    assert.ok(!bound.has('makeRedefinesToken'), name + ' 不得在匯入行之外綁定 makeRedefinesToken')
    assert.ok(!bound.has('redefinesToken'), name + ' 不得在工廠行之外綁定 redefinesToken')
  }
})
