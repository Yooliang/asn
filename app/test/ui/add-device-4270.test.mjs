import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAddDevice } from '../../ui/lib/account/add-device.mjs'

const CODE = 'ABCD2345'
const BIND = { vendor: 'claude', account: 'me@example.test' }
const PEEK = { kind: 'cloud', name: '小真', age_s: 200 }
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)) }

function flowOf(over = {}) {
  const calls = []
  const rec = (name, result) => async (...a) => { calls.push([name, ...a]); return typeof result === 'function' ? result(...a) : result }
  const api = {
    peek: rec('peek', PEEK),
    approve: rec('approve', { id: 't1-box', name: '小真' }),
    claim: rec('claim', { id: 't1-cloud', name: '小真', kind: 'cloud', account: { vendor: 'claude', email: 'me@example.test' } }),
    create: rec('create', { id: 't1-new', name: '雲端代理', key: 'SECRET' }),
    list: rec('list', { nodes: [] }),
    revoke: rec('revoke', null),
    ...over,
  }
  const flow = createAddDevice({ api, reactive: o => o, status: async () => ({ signed_in: true }), copy: async () => {}, read: async () => CODE })
  return { flow, calls, names: () => calls.map(c => c[0]) }
}

test('#4270 掛到帳號時也能填節點代號：認領帶著帳號與節點代號一起送', async () => {
  const { flow, calls, names } = flowOf()
  flow.start('agent', { bind: BIND })
  flow.toCode()
  flow.input(0, CODE)
  await settle()
  assert.deepEqual(flow.state.account, BIND)
  flow.state.nodeId = ' t1-cloud '
  await flow.confirm()
  assert.deepEqual(names(), ['peek', 'peek', 'claim'])
  assert.deepEqual(calls[2].slice(1), ['ABCD-2345', '小真', BIND, 't1-cloud'])
  assert.equal(flow.state.page, 'joined')
})

test('#4270 撤銷送出中再按一次不重複送：後台只收到一次，第二下回 false', async () => {
  let release
  const { flow, calls } = flowOf({ revoke: async id => { calls.push(['revoke', id]); await new Promise(r => { release = r }) } })
  const first = flow.revoke('t1-cloud')
  assert.equal(flow.state.busy, true)
  assert.equal(await flow.revoke('t1-cloud'), false)
  assert.equal(await flow.revoke('t1-other'), false)
  assert.deepEqual(calls.filter(c => c[0] === 'revoke'), [['revoke', 't1-cloud']])
  release()
  assert.equal(await first, true)
  assert.equal(flow.state.busy, false)
  assert.deepEqual(flow.state.revoked, ['t1-cloud'])
})
