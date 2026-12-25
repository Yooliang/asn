import test from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { tierOf } from '../../ui/lib/chat/sent-status.mjs'

const T0 = 1_700_000_000_000
const AT = '2023-11-14T22:13:20.000Z'

function open(rows) {
  const transport = { sentStatus: async () => rows, list: async () => ({ members: [] }), inbox: async () => [], ack: async () => ({}) }
  const core = new AsnCore({ transport, store: { load: async () => null, save: async () => {} }, selfNode: 'T', windowName: 'me', now: () => T0, isActive: () => true, statusPollMs: 1e9, pollMs: 1e9, rosterMs: 1e9, localMs: 0 })
  core.logs.set('M/甲', [{ k: 'me', id: 'a', t: T0 - 1000 }, { k: 'me', id: 'b', t: T0 - 900 }])
  core.logs.set('M/乙', [{ k: 'me', id: 'c', t: T0 - 800 }])
  const redrawn = []
  core.on('log', id => redrawn.push([id, core.logs.get(id).map(tierOf).join()]))
  return { core, redrawn }
}

test('#7851 查到已送達、已讀：有變的那一段對話重送一次，沒變的不送', async () => {
  const { core, redrawn } = open([{ id: 'a', delivered_at: AT, acked_at: AT }, { id: 'b', delivered_at: AT }, { id: 'c' }])
  await core.refreshSentStatus('force')
  assert.deepEqual(redrawn, [['M/甲', 'read,delivered']])
})

test('#7851 查了沒有變：一段都不重送', async () => {
  const { core, redrawn } = open([{ id: 'a' }, { id: 'c' }])
  await core.refreshSentStatus('force')
  assert.deepEqual(redrawn, [])
})
