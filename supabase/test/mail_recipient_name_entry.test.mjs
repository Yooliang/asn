import { test } from 'node:test'
import assert from 'node:assert/strict'
import { relayEntry } from './_relay_entry_pair.mjs'

const node = { id: 'w9', bell_topic: 'bell-w9', role: 'member', tenant_id: '00000000-0000-4000-8000-00000000000a' }

test('寄信：收件人名字一般的照收，帶換行的不收', async () => {
  const sent = []
  const db = { query: async () => ({ rows: [node] }) }
  const entry = relayEntry(db, async (fn, args) => {
    if (fn !== 'asn_relay_send') return null
    sent.push(args.p_to_agent)
    return { id: '00000000-0000-4000-8000-000000000001' }
  })
  const send = to_agent => entry.call('w9', null, 'send', { to_node: 'w9', from_agent: '小明', to_agent, body: '內文' })
  for (const name of ['阿華', '小寶（工作機）/二號', undefined]) assert.equal((await send(name)).status, 200, String(name))
  assert.deepEqual(sent, ['阿華', '小寶（工作機）/二號', null])
  for (const name of ['阿華\n二號', '阿華\r', '阿華\t']) assert.deepEqual(await send(name), { status: 400, body: { error: 'bad_request' } })
  assert.equal(sent.length, 3)
})
