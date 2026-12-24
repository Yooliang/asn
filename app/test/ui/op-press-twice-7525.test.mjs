import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOpRunner } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { PID, fid } from '../fake-relay.mjs'

const who = name => ({ id: fid('H', name), node: 'H', partnerId: PID('H', name), agent: name, nick: name, status: 'offline', engine: 'claude', device: '設備' })

function rig() {
  const w = { sent: [], open: [], state: { runs: {} } }
  w.runner = createOpRunner({
    api: {}, state: w.state, failInBar: () => true, setTimer: () => 1, clearTimer: () => {},
    run: (_api, friend, op, _input, { onUpdate }) => {
      w.sent.push([friend.agent, op])
      onUpdate({ phase: 'working', done: false, text: `${op}中` })
      return new Promise(r => w.open.push(view => { onUpdate(view); r(view) }))
    },
  })
  return w
}

test('#7525 同一顆連按兩下：只送一次，進度照常，做完寫結果', async () => {
  const w = rig()
  const f = who('小文')
  const first = w.runner.start(f, 'resume', {})
  const again = w.runner.start(f, 'resume', {})
  assert.deepEqual(w.sent, [['小文', 'resume']])
  assert.equal(w.state.runs[f.id].view.text, 'resume中')
  w.open[0]({ phase: 'done', done: true, text: '已喚醒' })
  assert.equal((await first).text, '已喚醒')
  assert.equal((await again).text, '已喚醒')
  assert.equal(w.state.runs[f.id].view.phase, 'done')
})

test('#7525 做完或失敗後再按，照常再送', async () => {
  for (const phase of ['done', 'failed']) {
    const w = rig()
    const f = who('小文')
    const first = w.runner.start(f, 'resume', {})
    w.open[0]({ phase, done: true, text: 'x' })
    await first
    w.runner.start(f, 'resume', {})
    assert.equal(w.sent.length, 2, phase)
  }
})

test('#7525 送出時出錯也不會卡住下一次', async () => {
  let n = 0
  const runner = createOpRunner({ api: {}, state: { runs: {} }, run: async () => { n += 1; throw new Error('x') } })
  await assert.rejects(runner.start(who('小文'), 'resume', {}))
  await assert.rejects(runner.start(who('小文'), 'resume', {}))
  assert.equal(n, 2)
})

test('#7525 換班進行中按關閉視窗：照舊送得出去', () => {
  const w = rig()
  const f = who('小文')
  w.runner.start(f, 'handover', {})
  w.runner.start(f, 'close', {})
  assert.deepEqual(w.sent.map(x => x[1]), ['handover', 'close'])
})

test('#7525 中途操作別人再回來按同一顆：不重送，接著看到原本的進度', () => {
  const w = rig()
  const [a, b] = [who('甲'), who('乙')]
  w.runner.start(a, 'resume', {})
  w.runner.start(b, 'close', {})
  assert.deepEqual(Object.keys(w.state.runs), [b.id])
  w.runner.start(a, 'resume', {})
  assert.equal(w.sent.length, 2)
  assert.deepEqual(Object.keys(w.state.runs), [a.id])
  assert.equal(w.state.runs[a.id].view.text, 'resume中')
})
