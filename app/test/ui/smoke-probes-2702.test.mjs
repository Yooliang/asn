// #2702／#2704：操作失敗改走結果提示後，冒煙探測的前提也跟著改（守門：探測不能退回舊前提）。
import test from 'node:test'
import assert from 'node:assert/strict'
import mchat from '../smoke/probes/mchat.mjs'
import opProgress, { opProgressProbeSource } from '../smoke/probes/opProgress.mjs'

test('_2702_手機喚醒探測_後台要回還在處理_否則送出即失敗而狀態列沒有進度', () => {
  const t = mchat.table({ probe: { mchat: { wake: true } } })
  assert.equal(t.android_partner_op.id, 'op-1')
  assert.equal(t.android_partner_ops.ops[0].status, 'pending')
  assert.equal(mchat.table({ probe: { mchat: { wake: false } } }), undefined)
})

test('_2702_操作失敗探測_看結果提示且狀態列不留失敗字', () => {
  for (const mode of ['desk', 'phone']) {
    const src = opProgressProbeSource({ mode, want: 'failed' })
    assert.match(src, /\.asn-toast\.k-fail/)
    assert.match(src, /狀態列不該還留著/)
  }
  assert.ok(opProgress.scenarios.some(s => s.name.startsWith('m-op-failed')))
})
