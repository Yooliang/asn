// #2702／#2704：操作失敗改走結果提示後，冒煙探測的前提也跟著改（守門：探測不能退回舊前提）。
// 開發紀律四之二（#2745）：對話開著時，夥伴操作失敗改留在對話底部那一條（不跳結果提示、不自己消失、不放按鈕）；探測的前提跟著換成這個。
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

test('_2702_操作失敗探測_失敗留在底部那一條且不跳結果提示、不自己消失、不放按鈕', () => {
  for (const mode of ['desk', 'phone']) {
    const src = opProgressProbeSource({ mode, want: 'failed' })
    assert.match(src, /\.is-failed/, '失敗要看底部條的失敗樣式')
    assert.match(src, /\.asn-toast\.k-fail/, '同時要確認沒有另跳結果提示')
    assert.match(src, /不該再跳一則結果提示/)
    assert.match(src, /失敗不該自己消失/)
    assert.match(src, /失敗訊息旁不放按鈕/)
    assert.doesNotMatch(src, /狀態列不該還留著/, '不能退回「失敗清掉狀態列、改跳結果提示」的舊前提')
  }
  assert.ok(opProgress.scenarios.some(s => s.name.startsWith('m-op-failed')))
})
