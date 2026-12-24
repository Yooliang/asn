import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { aliasDefs, aliasProperty } from '../helpers/token-font-page-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const LOCAL_OK = []
const migrated = guardsImporting('aliasDefs', 'token-font-page-2105')

test('#5657 aliasDefs／aliasProperty 共用出口：與原本地定義逐字等價的別名判定', () => {
  assert.deepEqual(aliasDefs(':root{--asn-fs:var(--fs-2,12px);--asn-fs-s:var(--fs-1,11px)}', '--asn-fs'), ['var(--fs-2,12px)'])
  assert.deepEqual(aliasDefs(':root{--asn-fs:var(--fs-2,12px);--asn-fs-s:var(--fs-1,11px)}', '--asn-fs-s'), ['var(--fs-1,11px)'])
  assert.deepEqual(aliasDefs('.a{--asn-fs-x:9px}', '--asn-fs'), [])
  assert.deepEqual(aliasDefs('/* --asn-fs:9px */ .a{color:red}', '--asn-fs'), [])
  assert.deepEqual(aliasDefs('.a{content:"--asn-fs:9px"}', '--asn-fs'), [])
  assert.deepEqual(aliasDefs('/*}--asn-fs:9px*/.a{content:"}--asn-fs:9px"}', '--asn-fs'), [])
  assert.equal(aliasProperty('@property --asn-fs{syntax:"<length>";inherits:false}'), true)
  assert.equal(aliasProperty('@property --asn-fs-s{syntax:"<length>";inherits:false}'), true)
  assert.equal(aliasProperty('@property --asn-fsx{syntax:"<length>"}'), false)
  assert.equal(aliasProperty('/* @property --asn-fs{} */ .a{color:red}'), false)
  assert.equal(aliasProperty('.a{color:red}'), false)
})

test('#5657 已遷 font 守門走共用 aliasDefs／aliasProperty、本地定義不再存在（#6847 自己掃，不列檔名）', () => {
  assert.ok(migrated.length >= 1, `只掃到 ${migrated.length} 支走共用 aliasDefs 的守門，至少要一支`)
  assert.deepEqual(strayLocals('aliasDefs', LOCAL_OK), [], '守門不得自己定義 aliasDefs：改回本地定義，或新守門沒接共用出口')
  assert.deepEqual(strayLocals('aliasProperty', LOCAL_OK), [], '守門不得自己定義 aliasProperty：改回本地定義，或新守門沒接共用出口')
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\baliasDefs\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-font-page 匯入 aliasDefs')
    const imported = importLine.match(/\{([^}]+)\}/)[1].split(',').map(s => s.trim())
    assert.ok(imported.includes('aliasDefs'), name + ' 匯入清單要有裸名 aliasDefs、不准別名頂替')
    assert.ok(imported.includes('aliasProperty'), name + ' 匯入清單要有裸名 aliasProperty、不准別名頂替')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('aliasDefs'), name + ' 的 BANNED_NAMES 那行要釘住 aliasDefs')
    assert.ok(banned.includes('aliasProperty'), name + ' 的 BANNED_NAMES 那行要釘住 aliasProperty')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('aliasDefs'), name + ' 不得在匯入行之外綁定 aliasDefs')
    assert.ok(!boundNames(lexJs(rest).tokens).has('aliasProperty'), name + ' 不得在匯入行之外綁定 aliasProperty')
  }
})

test('#5657 aliasDefs／aliasProperty 匯入者恰為掃到的清單：目錄掃描 font 守門匯入者與本地定義者', () => {
  const guards = fs.readdirSync(here).filter(f => /^token-font-.*-2105\.test\.mjs$/.test(f))
  assert.ok(guards.length >= 20, 'font 守門掃描數量異常，登記掃描可能是空的')
  const importers = guards
    .filter(f => splitLines(fs.readFileSync(path.join(here, f), 'utf8')).some(line => /^import \{[^}]*\baliasDefs\b[^}]*\} from '\.\.\/helpers\/token-font-page-2105\.mjs'$/.test(line)))
    .map(f => f.replace(/\.test\.mjs$/, ''))
    .sort()
  assert.deepEqual(importers, [...migrated].sort(), '匯入共用 aliasDefs 的 font 守門要一行真匯入、恰為掃到的清單')
  const localDefs = guards.filter(f => /const aliasDefs\s*=|const aliasProperty\s*=/.test(fs.readFileSync(path.join(here, f), 'utf8')))
  assert.deepEqual(localDefs, [], 'font 守門不得再有本地 aliasDefs／aliasProperty 定義')
})
