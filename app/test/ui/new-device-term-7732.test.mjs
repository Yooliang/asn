import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRemoteUpdateFlow } from '../../ui/lib/update/remote-update-flow.mjs'

const rig = () => {
  const st = { nodes: ['old'], calls: 0, t: 1_000_000, fail: false }
  const flow = createRemoteUpdateFlow({
    mine: { value: {} }, errs: {}, errorText: String, isHidden: () => false, now: () => st.t, setTimer: () => 0, clearTimer: () => {},
    api: { remoteStatus: async () => { st.calls++; if (st.fail) throw new Error('連不上'); return { nodes: st.nodes.map(id => ({ id, update: null })) } }, remoteRequest: async () => {} },
  })
  return { st, flow }
}

test('#7732 開著的時候才加進來的電腦：問到不認識的就再問一次後台，認得的不問', async () => {
  const { st, flow } = rig()
  await flow.refresh()
  assert.equal(await flow.owns('old'), true)
  assert.equal(st.calls, 1)
  st.nodes.push('new')
  assert.equal(await flow.owns('new'), true)
  assert.equal(st.calls, 2)
})

test('#7732 不是自己帳號的電腦：30 秒內只問一次，過了才再問；兩台各算各的', async () => {
  const { st, flow } = rig()
  await flow.refresh()
  assert.equal(await flow.owns('other'), false)
  assert.equal(await flow.owns('other'), false)
  assert.equal(st.calls, 2)
  st.nodes.push('new')
  assert.equal(await flow.owns('new'), true)
  assert.equal(st.calls, 3)
  st.t += 30_000
  assert.equal(await flow.owns('other'), false)
  assert.equal(st.calls, 4)
})

test('#7732 後台連不上：先當不是，之後再問得到就好', async () => {
  const { st, flow } = rig()
  st.fail = true
  assert.equal(await flow.owns('old'), false)
  st.fail = false
  st.t += 30_000
  assert.equal(await flow.owns('old'), true)
})
