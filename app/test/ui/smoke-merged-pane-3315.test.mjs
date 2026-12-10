import test from 'node:test'
import assert from 'node:assert/strict'
import probe from '../smoke/probes/mergedNarrowPane.mjs'
import { INPUT_MIN_W } from '../../ui/lib/roster/merge.mjs'

const widthCheck = () => {
  const line = probe.source({ mergedNarrowPane: 'narrow' }).split('\n').find(l => l.includes('輸入框被擠到只剩'))
  const run = new Function('input', `${line}\n  return { ok: true }`)
  return width => run(() => ({ getBoundingClientRect: () => ({ width }) }))
}

test('_3315_整合視窗輸入框寬度檢查_差不到半像素放行_再窄照擋', () => {
  const check = widthCheck()
  assert.deepEqual(check(INPUT_MIN_W), { ok: true })
  assert.deepEqual(check(INPUT_MIN_W - 0.5), { ok: true })
  assert.equal(check(INPUT_MIN_W - 0.6).ok, false)
  assert.equal(check(INPUT_MIN_W - 1).ok, false)
})
