import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { createInboxShare } from '../../ui/lib/web/web-inbox-share.mjs'
import { memStore, sleep } from '../helpers.mjs'

const P = `p_${'a'.repeat(20)}`
const T0 = 1_770_000_000_000
const idOf = n => `0000000${n}-1111-4111-8111-111111111111`
const mail = n => ({ id: idOf(n), from_node: 'W', from_agent: '小明', from_partner_id: P, to_agent: 'ME', body: `第 ${n} 則`, created_at: new Date(T0 + n * 1000).toISOString() })

function browser() {
  const tabs = new Set()
  return { makeChannel: () => {
    const c = { onmessage: null, postMessage(data) { for (const t of tabs) if (t !== c) queueMicrotask(() => t.onmessage?.({ data: structuredClone(data) })) } }
    tabs.add(c)
    return c
  } }
}

function rig(t, { makeChannel = browser().makeChannel, share = true } = {}) {
  const server = { mails: [], calls: [], sent: [] }
  const tab = async (who = 'a@example.com') => {
    const me = { who }
    const backend = { call: async (action, { body } = {}) => {
      server.calls.push(action)
      if (action === 'inbox') return { messages: server.mails.map(m => ({ ...m })) }
      if (action === 'ack') { server.mails = server.mails.filter(m => !body.ids.includes(m.id)); return {} }
      return {}
    } }
    const host = createWebHost({ backend, storage: { getItem: () => null, setItem() {}, removeItem() {} }, inboxShare: share ? wake => createInboxShare({ who: () => me.who, wake, makeChannel, log() {} }) : null })
    const notes = []
    const core = new AsnCore({
      transport: {
        list: async () => ({ members: [{ id: 'T', agents: [] }, { id: 'W', agents: [{ name: '小明', status: 'idle', cwd_label: 'x', partner_id: P }] }] }),
        inbox: () => host.invoke('relay_inbox', {}), ack: ids => host.invoke('relay_ack', { ids }),
        history: async () => ({ messages: server.sent }),
      },
      store: memStore(), selfNode: 'T', windowName: 'ME', now: () => T0 + 60_000, pollMs: 1e8, rosterMs: 1e8, localMs: 0, statusPollMs: 1e8,
    })
    core.on('notify', n => notes.push(n.kind))
    await host.listen('relay-bell', p => { if (p.kind === 'mail') void core.pull('bell') })
    t.after(() => core.stop())
    await core.start()
    return { core, notes, me, texts: () => core.logOf(`W/${P}`).map(m => m.text), unread: () => core.friends.get(`W/${P}`).unread }
  }
  return { server, tab }
}

test('#7686 同時開兩個分頁：一個收到的信，另一個也看得到，只響一次、不多問後台', async t => {
  const { server, tab } = rig(t)
  const a = await tab(), b = await tab()
  server.mails = [mail(1), mail(2)]
  server.calls.length = 0
  await a.core.pull()
  await sleep(30)
  assert.deepEqual([a.texts(), b.texts()], [['第 1 則', '第 2 則'], ['第 1 則', '第 2 則']])
  assert.deepEqual([a.unread(), b.unread()], [2, 2])
  assert.deepEqual([a.notes, b.notes], [['msg', 'msg'], []])
  assert.deepEqual(server.calls, ['inbox', 'ack'])
})

test('兩個分頁同時去收，信不會重複、未讀不會多算', async t => {
  const { server, tab } = rig(t)
  const a = await tab(), b = await tab()
  server.mails = [mail(1), mail(2)]
  await Promise.all([a.core.pull(), b.core.pull()])
  await sleep(30)
  for (const x of [a, b]) { assert.deepEqual(x.texts(), ['第 1 則', '第 2 則']); assert.equal(x.unread(), 2) }
})

test('在一個分頁說的話，對方回了之後另一個分頁也補得到', async t => {
  const { server, tab } = rig(t)
  const a = await tab(), b = await tab()
  server.sent = [{ id: idOf(7), dir: 'me', body: '我先問', created_at: new Date(T0).toISOString() }]
  server.mails = [mail(1)]
  await a.core.pull()
  await sleep(30)
  assert.deepEqual(b.texts(), ['我先問', '第 1 則'])
})

test('另一個分頁是別的帳號，或中途換了帳號：信不會過去', async t => {
  const { server, tab } = rig(t)
  const a = await tab(), other = await tab('b@example.com'), out = await tab('')
  server.mails = [mail(1)]
  await a.core.pull()
  await sleep(30)
  assert.deepEqual([other.texts(), out.texts()], [[], []])
  let wakes = 0, port = null
  const s = createInboxShare({ who: () => who, wake: () => { wakes++ }, makeChannel: () => (port = { postMessage() {} }), log() {} })
  let who = 'a@example.com'
  port.onmessage({ data: { who, mails: [mail(3)] } })
  assert.equal(wakes, 1)
  who = 'b@example.com'
  assert.deepEqual(await s.inbox(async () => ({ messages: [] })), { messages: [] })
})

test('瀏覽器沒有分頁互通：照原本自己收自己的', async t => {
  const { server, tab } = rig(t, { makeChannel: () => { throw new Error('沒有') } })
  const a = await tab()
  server.mails = [mail(1)]
  await a.core.pull()
  assert.deepEqual(a.texts(), ['第 1 則'])
  assert.deepEqual(server.mails, [])
})
