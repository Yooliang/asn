import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { allCornerShapeProps } from '../helpers/token-radius-scan-2105.mjs'
import { boundNames, lexJs } from '../helpers/js-import-guard-2105.mjs'
import { bannedNamesOf } from '../helpers/banned-names-2105.mjs'
import { guardsImporting, strayLocals } from '../helpers/guard-scan-2105.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const splitLines = source => source.split(/\r\n|[\n\r\u2028\u2029]/)
const LOCAL_OK = []

test('#5657 allCornerShapeProps 共用出口：all／corner-shape（含廠家前綴與跳脫寫法）判有，與原本地版等價', () => {
  assert.deepEqual(allCornerShapeProps('.a{all:unset}'), ['all'])
  assert.deepEqual(allCornerShapeProps('.a{corner-shape:squircle}'), ['corner-shape'])
  assert.deepEqual(allCornerShapeProps('.a{-webkit-corner-shape:squircle}'), ['-webkit-corner-shape'])
  assert.deepEqual(allCornerShapeProps('.a{corner-top-left-shape:squircle}'), ['corner-top-left-shape'])
  assert.deepEqual(allCornerShapeProps(String.raw`.a{\61 ll:unset}`), ['all'])
  assert.deepEqual(allCornerShapeProps('.a{ALL:unset;Corner-Shape:squircle}'), ['all', 'corner-shape'])
})

test('#5657 allCornerShapeProps 共用出口：註解與字串內的假宣告、近似字不判有', () => {
  assert.deepEqual(allCornerShapeProps('/* .a{all:unset} */'), [])
  assert.deepEqual(allCornerShapeProps('.a{content:"all:unset"}'), [])
  assert.deepEqual(allCornerShapeProps('.a{all-foo:unset}'), [])
  assert.deepEqual(allCornerShapeProps('.a{border-radius:4px}'), [])
  assert.deepEqual(allCornerShapeProps(''), [])
})

test('#5657 radius allCornerShapeProps 掃到的已遷守門走共用出口、本地定義不再存在', () => {
  const migrated = guardsImporting('allCornerShapeProps', 'token-radius-scan-2105')
  assert.ok(migrated.length >= 9, '從 token-radius-scan 匯入 allCornerShapeProps 的守門只掃到 ' + migrated.length + ' 支')
  assert.deepEqual(strayLocals('allCornerShapeProps', LOCAL_OK), [])
  for (const name of migrated) {
    const source = fs.readFileSync(path.join(here, name + '.test.mjs'), 'utf8')
    const lines = splitLines(source)
    const importLine = lines.find(line => /^import \{[^}]*\ballCornerShapeProps\b[^}]*\} from '\.\.\/helpers\/token-radius-scan-2105\.mjs'$/.test(line))
    assert.ok(importLine, name + ' 要有一行真匯入從 token-radius-scan 匯入 allCornerShapeProps')
    const banned = bannedNamesOf(lines.join('\n')) ?? []
    assert.ok(banned.includes('allCornerShapeProps'), name + ' 的 BANNED_NAMES 那行要釘住 allCornerShapeProps')
    const rest = lines.filter(line => line !== importLine).join('\n')
    assert.ok(!boundNames(lexJs(rest).tokens).has('allCornerShapeProps'), name + ' 不得在匯入行之外綁定 allCornerShapeProps')
  }
})
