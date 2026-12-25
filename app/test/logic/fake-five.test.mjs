import test from 'node:test'
import assert from 'node:assert/strict'
import { fakeFive, toNextDay } from '../helpers/fake-five.mjs'

test('半夜十二點前幾秒：換日的計時照真的排，不算進訊息列的倒數', t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 31, 23, 59, 52) })
  assert.equal(toNextDay(), 9000)
  const five = fakeFive()
  try {
    clearTimeout(setTimeout(() => {}, toNextDay()))
    assert.equal(five.pending.size, 0)
    const id = setTimeout(() => {}, 5000)
    assert.deepEqual([five.pending.size, five.armed], [1, [5000]])
    clearTimeout(id)
    assert.equal(five.pending.size, 0)
  } finally { five.restore() }
})
