import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { savedUnread } from '../../ui/lib/chat/read-sync.mjs'
import { memStore } from '../helpers.mjs'

const P = `p_${'a'.repeat(20)}`
const T0 = 1_770_000_000_000
const mail = n => ({ id: `0000000${n}-1111-4111-8111-111111111111`, from_node: 'W', from_agent: '小明', from_partner_id: P, to_agent: 'ME', body: `第 ${n} 則`, created_at: new Date(T0 + n * 1000).toISOString() })

function rig(t) {
  const server = { mails: [1, 2, 3].map(mail), marks: {}, ackFails: false }
  const store = memStore()
  const open = async () => {
    const core = new AsnCore({
      transport: {
        list: async () => ({ members: [{ id: 'T', agents: [] }, { id: 'W', agents: [{ name: '小明', status: 'idle', cwd_label: 'x', partner_id: P }] }] }),
        inbox: async () => ({ messages: server.mails.map(m => ({ ...m })) }),
        ack: async ids => { if (server.ackFails) throw new Error('ack 連線失敗'); server.mails = server.mails.filter(m => !ids.includes(m.id)) },
        readSync: async ({ marks }) => { for (const m of marks) server.marks[m.key] = Math.max(server.marks[m.key] ?? 0, m.at); return { marks: { ...server.marks } } },
      },
      store, selfNode: 'T', windowName: 'ME', now: () => T0 + 60_000, pollMs: 1e8, rosterMs: 1e8, localMs: 0, statusPollMs: 1e8,
    })
    t.after(() => core.stop())
    await core.start()
    await core.syncReads(true)
    return core
  }
  return { server, open }
}
const unread = core => core.friends.get(`W/${P}`).unread

test('#7671 還沒看的訊息，關掉再打開未讀數還在；看過就不再出現', async t => {
  const { open } = rig(t)
  let core = await open()
  assert.equal(unread(core), 3)
  await core.stop()
  core = await open()
  assert.equal(unread(core), 3)
  core.markRead(`W/${P}`)
  await core.stop()
  core = await open()
  assert.equal(unread(core), 0)
  await core.stop()
})

test('關著的時候在別台看了一部分，打開只剩沒看的', async t => {
  const { server, open } = rig(t)
  let core = await open()
  await core.stop()
  server.marks[P] = T0 + 2000
  core = await open()
  assert.equal(unread(core), 1)
  await core.stop()
})

test('收到了但沒來得及跟後台說，重開再收一次不會多算', async t => {
  const { server, open } = rig(t)
  server.marks[P] = T0
  server.ackFails = true
  let core = await open()
  await core.stop()
  server.ackFails = false
  core = await open()
  assert.equal(unread(core), 3)
  await core.stop()
})

test('存檔裡的未讀數只收正整數', () => {
  assert.deepEqual([3, 0, -1, 1.5, '3', null, undefined].map(n => savedUnread({ unread: n })), [3, 0, 0, 0, 0, 0, 0])
})
