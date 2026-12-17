import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHistoryGate } from '../../ui/lib/core/history-gate.mjs'

function fakeHistory() {
  const calls = []
  return { calls, back: () => calls.push(['back']), go: d => calls.push(['go', d]) }
}

test('沒有事在等：不忙、whenSettled 馬上完成、take 回 null', async () => {
  const gate = createHistoryGate(fakeHistory())
  assert.equal(gate.busy(), false)
  assert.equal(gate.take(), null)
  await gate.whenSettled()
})

test('back／go：記下要等的事並退記錄，退完（take）之前一直忙', () => {
  const h = fakeHistory()
  const gate = createHistoryGate(h)
  const then = { tab: 'chats' }
  gate.back(then)
  assert.deepEqual(h.calls, [['back']])
  assert.equal(gate.busy(), true)
  assert.equal(gate.take(), then)
  assert.equal(gate.busy(), false)
  gate.go({ close: true }, -3)
  assert.deepEqual(h.calls, [['back'], ['go', -3]])
  assert.equal(gate.busy(), true)
})

test('先記再退：歷史同步回 popstate 時，等的事已經在閘裡可以取', () => {
  let taken = 'unset'
  const gate = createHistoryGate({ back: () => { taken = gate.take() }, go: () => {} })
  gate.back({ tab: 'chats' })
  assert.deepEqual(taken, { tab: 'chats' }, '退記錄的當下閘裡就要有東西，晚記就收不到')
  assert.equal(gate.busy(), false)
})

test('whenSettled：等 popstate 才放行，沒退完（還在等）不放行', async () => {
  const gate = createHistoryGate(fakeHistory())
  gate.back({ tab: 'chats' })
  const seen = []
  const w = gate.whenSettled().then(() => seen.push('released'))
  await Promise.resolve()
  assert.deepEqual(seen, [], '還沒收到 popstate，不能放行')
  gate.settle()
  await Promise.resolve()
  assert.deepEqual(seen, [], '收到 popstate 但事還在等（退到的不是要的那一筆、要再退一次）：settle 也不放行')
  gate.take()
  gate.settle()
  await w
  assert.deepEqual(seen, ['released'])
})

test('所有等的人一起放行一次；放行之後才來等的人不會被重複叫', async () => {
  const gate = createHistoryGate(fakeHistory())
  gate.back({ tab: 'me' })
  const order = []
  const a = gate.whenSettled().then(() => order.push('a'))
  const b = gate.whenSettled().then(() => order.push('b'))
  gate.take(); gate.settle()
  await Promise.all([a, b])
  assert.deepEqual(order, ['a', 'b'])
  gate.settle()
  await gate.whenSettled()
  assert.deepEqual(order, ['a', 'b'], '再 settle 一次也不會重複叫')
})

test('窄版的返回與內頁走同一份等待閘，不各帶一份', () => {
  for (const f of ['narrow-back.mjs', 'narrow-fourth.mjs']) {
    const src = fs.readFileSync(new URL(`../../ui/lib/roster/${f}`, import.meta.url), 'utf8')
    assert.match(src, /import \{ createHistoryGate \} from '\.\.\/core\/history-gate\.mjs'/, f)
    assert.match(src, /createHistoryGate\(history\)/, f)
    assert.doesNotMatch(src, /\blet (pending|waiters)\b/, f)
  }
})
