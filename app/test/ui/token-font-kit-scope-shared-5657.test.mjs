import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aliasScopeDefs, kitScopeDefs } from '../helpers/token-font-scan-2105.mjs'

test('#5657 kitScopeDefs 共用出口：頂層 :root／.m-body 各自挑 --fs 與 --sp，與原本地版等價', () => {
  assert.deepEqual(kitScopeDefs(':root{--fs-1:11px;--sp-1:4px}.m-body{--fs-1:12px}'), { root: { '--fs-1': '11px' }, mBody: { '--fs-1': '12px' }, spRoot: { '--sp-1': '4px' } })
  assert.deepEqual(kitScopeDefs(':root{--fs-1:11px;}:root{--fs-2:12px;}').root, { '--fs-1': '11px', '--fs-2': '12px' })
  assert.deepEqual(kitScopeDefs('.never{--fs-1:11px;--sp-1:4px}'), { root: {}, mBody: {}, spRoot: {} })
})

test('#5657 kitScopeDefs 共用出口：巢狀 @media 內的 :root 不算頂層，註解與字串內的假宣告不挑', () => {
  assert.deepEqual(kitScopeDefs('@media print{:root{--fs-1:11px;--sp-1:4px}}'), { root: {}, mBody: {}, spRoot: {} })
  assert.deepEqual(kitScopeDefs('/*:root{--fs-1:99px}*/:root{--fs-2:12px;content:"--fs-3:99px"}').root, { '--fs-2': '12px' })
})

test('#5657 aliasScopeDefs 共用出口：--asn-fs／--asn-fs-s 只挑頂層 :root／.m-body，與 parts 原本地版等價', () => {
  assert.deepEqual(aliasScopeDefs(':root{--asn-fs:var(--fs-2,12px);--asn-fs-s:var(--fs-1,11px)}.m-body{--asn-fs:var(--fs-2,12px)}'), { aliasRoot: { '--asn-fs': 'var(--fs-2,12px)', '--asn-fs-s': 'var(--fs-1,11px)' }, aliasMBody: { '--asn-fs': 'var(--fs-2,12px)' } })
  assert.deepEqual(aliasScopeDefs('.never{--asn-fs:var(--fs-2,12px)}'), { aliasRoot: {}, aliasMBody: {} })
  assert.deepEqual(aliasScopeDefs('@media print{:root{--asn-fs:var(--fs-2,12px)}.m-body{--asn-fs-s:var(--fs-1,11px)}}'), { aliasRoot: {}, aliasMBody: {} })
  assert.deepEqual(aliasScopeDefs('/*:root{--asn-fs:99px}*/:root{content:"--asn-fs-s:99px"}'), { aliasRoot: {}, aliasMBody: {} })
})
