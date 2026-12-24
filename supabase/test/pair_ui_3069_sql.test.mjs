import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRelayApi } from '../../app/ui/lib/core/tauri.mjs'
import { createDmState, withPairs } from '../../app/ui/lib/chat/pair-transport.mjs'
import { createWebHost } from '../../app/ui/lib/web/web-host.mjs'
import { compatWorlds, PC_WIN, PHONE_WIN } from './_dm_world.mjs'
import { one, U1, PHN, PC, W1, WEB, P1 } from './_dm_fixture.mjs'

closeAtEnd()
const { skip, world } = await compatWorlds()
const SHELLS = [['電腦', PC, PC_WIN], ['手機', PHN, PHONE_WIN], ['網頁', WEB, null]]

function shell(w, node, win) {
  const sent = []
  const hit = (action, body, query = '') => { sent.push(action); return w.ok(w.e.call(node, U1, action + query, body)) }
  const agent = win === null ? '' : `&agent=${encodeURIComponent(win)}`
  const app = {
    relay_inbox: () => hit('inbox', undefined, agent),
    relay_ack: ({ ids }) => hit('ack', { ids }, agent),
    relay_send: ({ payload }) => hit('send', payload),
    relay_chat_history: ({ node: n, agent: a, partnerId }) => hit('chat_history', { node: n, agent: a, partner_id: partnerId }),
    relay_rooms: () => hit('room_list'),
    relay_pair: ({ action, body }) => hit(action, body),
  }
  const web = createWebHost({ backend: { call: (action, { query, body } = {}) => hit(action, body, Object.entries(query ?? {}).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('')) } })
  const api = makeRelayApi(win === null ? web.invoke : (cmd, args) => app[cmd](args ?? {}))
  const start = () => { const dm = createDmState(); return { dm, t: withPairs(api, { dm, windowName: () => win ?? '' }) } }
  return { api, sent, start }
}

const mailTo = async (w, body) => {
  const alias = await one(w.db, `select public.asn_person_alias('${U1}')`)
  return (await w.ok(w.ai1.send(PHN, alias, body, { expects_reply: true }))).id
}
const reply = (body, reply_to, x = {}) => ({ to_node: W1, to_agent: 'p01', body, reply_to, as_person: true, expects_reply: false, ...x })
const quoted = async (w, root, ids) => {
  const [m, ...more] = await w.w1.pull()
  assert.equal(more.length, 0)
  const status = await w.ai1.status([root])
  return { ok: ids.includes(m.reply_to), body: m.body, replied: !!status[0]?.replied_at }
}

for (const [name, node, win] of SHELLS) {
  test(`#3069 ${name}：回還沒記到序號的信，引用照樣在、對方那封算已回`, { skip }, async () => {
    const early = await world()
    const a = shell(early, node, win), first = a.start()
    const r1 = await mailTo(early, '群組列表還沒回來就先收到')
    const [m1] = (await first.t.inbox()).messages
    first.dm.note(await a.api.rooms())
    assert.equal(first.dm.on, true)
    await first.t.send(reply('回一', m1.id))
    assert.deepEqual(await quoted(early, r1, [r1, m1.id]), { ok: true, body: '回一', replied: true })

    const before = await world({ on: false })
    const b = shell(before, node, win), s = b.start()
    const r2 = await mailTo(before, '打開開關之前的信')
    const [m2] = (await s.t.inbox()).messages
    await s.t.ack([m2.id])
    await before.turn(true)
    s.dm.note(await b.api.rooms())
    await s.t.send(reply('回二', m2.id))
    assert.deepEqual(await quoted(before, r2, [r2, m2.id]), { ok: true, body: '回二', replied: true })

    const again = await world()
    const c = shell(again, node, win), old = c.start()
    old.dm.note(await c.api.rooms())
    const r3 = await mailTo(again, '關掉程式之前收到')
    const [m3] = (await old.t.inbox()).messages
    await old.t.ack([m3.id])
    const fresh = c.start()
    fresh.dm.note(await c.api.rooms())
    await fresh.t.send(reply('回三', m3.id))
    assert.deepEqual(await quoted(again, r3, [r3, m3.id]), { ok: true, body: '回三', replied: true })
  })

  test(`#3069 ${name}：開關打開後開對話、寄、收、確認都走兩人對話；關著時一個新動作都不送`, { skip }, async () => {
    const w = await world({ on: false })
    const s = shell(w, node, win), { dm, t } = s.start()
    dm.note(await s.api.rooms())
    s.sent.length = 0
    await t.send(reply('關著', undefined))
    await w.w1.ack((await w.w1.pull()).map(m => m.id))
    await mailTo(w, '關著收')
    await t.ack((await t.inbox()).messages.map(m => m.id))
    assert.deepEqual(s.sent, ['send', 'inbox', 'ack'])

    await w.turn(true)
    dm.note(await s.api.rooms())
    s.sent.length = 0
    const stored = await w.stored()
    await t.send(reply('你好', undefined, { expects_reply: true }))
    assert.deepEqual(s.sent, ['pair_open', 'room_post'])
    const [ask] = await w.w1.pull()
    assert.equal(ask.body, '你好')
    await w.w1.ack([ask.id])
    const root = await mailTo(w, '在')
    const got = (await t.inbox()).messages.filter(m => m.body === '在')
    assert.ok(got.length >= 1)
    s.sent.length = 0
    await t.send(reply('收到', got[0].id))
    assert.deepEqual(s.sent, ['pair_open', 'room_post'], '這次執行收過的信照舊直接帶序號')
    assert.deepEqual(await quoted(w, root, [root, got[0].id]), { ok: true, body: '收到', replied: true })
    s.sent.length = 0
    await t.ack([...new Set(got.map(m => m.id))])
    assert.deepEqual(s.sent, ['room_ack'])
    assert.deepEqual((await t.inbox()).messages, [])
    assert.deepEqual((await t.history(W1, 'p01', P1)).messages.map(m => m.body).slice(-3), ['你好', '在', '收到'])
    assert.equal(await w.stored(), stored, '舊表沒有多寫')
  })
}
