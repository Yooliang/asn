import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aliasDefs, aliasProperty } from '../helpers/token-font-page-2105.mjs'

test('#6274 aliasDefs 先解 CSS 跳脫再比對：跳脫寫法的別名宣告也要抓到', () => {
  assert.deepEqual(aliasDefs(':root{\\--asn-fs:9px}', '--asn-fs'), ['9px'])
  assert.deepEqual(aliasDefs(':root{--asn\\2d fs:9px}', '--asn-fs'), ['9px'])
  assert.deepEqual(aliasDefs(':root{--asn-fs:var(--fs-2,12px)}', '--asn-fs'), ['var(--fs-2,12px)'])
})

test('#6274 aliasDefs 回傳值去掉前後空白：判定拿到的是乾淨的值', () => {
  assert.deepEqual(aliasDefs(':root{--asn-fs:   9px   ;}', '--asn-fs'), ['9px'])
  assert.deepEqual(aliasDefs(':root{--asn-fs:\n\t9px\n}', '--asn-fs'), ['9px'])
})

test('#6274 aliasDefs 只抓宣告位置：選擇器內的同名字串與較長的名字不算', () => {
  assert.deepEqual(aliasDefs('.a{color:red}', '--asn-fs'), [])
  assert.deepEqual(aliasDefs(':root{--asn-fs-s:9px}', '--asn-fs'), [])
  assert.deepEqual(aliasDefs(':root{--asn-fsx:9px}', '--asn-fs'), [])
  assert.deepEqual(aliasDefs('.a{x--asn-fs:9px}', '--asn-fs'), [])
  assert.deepEqual(aliasDefs('.a{color:red;--asn-fs:9px}', '--asn-fs'), ['9px'])
})

test('#6274 aliasProperty 先解 CSS 跳脫：跳脫寫法的註冊也要抓到', () => {
  assert.equal(aliasProperty('@\\70roperty --asn-fs{syntax:"*";inherits:false}'), true)
  assert.equal(aliasProperty('@property --asn\\2d fs{syntax:"*";inherits:false}'), true)
  assert.equal(aliasProperty('@property --asn-fs{syntax:"*";inherits:false}'), true)
})

test('#6274 aliasProperty 名字邊界：只認 --asn-fs 與 --asn-fs-s，較長的名字不算', () => {
  assert.equal(aliasProperty('@property --asn-fs-s{syntax:"*"}'), true)
  assert.equal(aliasProperty('@property --asn-fs-x{syntax:"*"}'), false)
  assert.equal(aliasProperty('@property --asn-fsx{syntax:"*"}'), false)
  assert.equal(aliasProperty('@property --asn-fs-s-x{syntax:"*"}'), false)
})
