import test from 'node:test'
import assert from 'node:assert/strict'
import opProgress, { opProgressProbeSource } from '../smoke/probes/opProgress.mjs'

test('_2702_操作失敗探測_失敗留在底部那一條且不跳結果提示、不放按鈕、不留舊的永不消失檢查', () => {
  for (const mode of ['desk', 'phone']) {
    const src = opProgressProbeSource({ mode, want: 'failed' })
    assert.match(src, /\.is-failed/, '失敗要看底部條的失敗樣式')
    assert.match(src, /\.asn-toast\.k-fail/, '同時要確認沒有另跳結果提示')
    assert.match(src, /不該再跳一則結果提示/)
    assert.doesNotMatch(src, /失敗不該自己消失/, '#3827：失敗會依字數自動退回額度列，探測不該再要求永不消失')
    assert.match(src, /失敗訊息旁不放按鈕/)
    assert.doesNotMatch(src, /狀態列不該還留著/, '不能退回「失敗清掉狀態列、改跳結果提示」的舊前提')
  }
  assert.ok(opProgress.scenarios.some(s => s.name.startsWith('list-op-failed')))
})
