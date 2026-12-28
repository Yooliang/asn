import test from 'node:test'
import assert from 'node:assert/strict'
import { answers, resize, settle } from '../helpers/list-page-rig.mjs'

const ME = '~u:me', AI = 'self~財務'
const MEMBERS = [{ key: ME, label: '小明', member_kind: 'human', role: 'owner', mine: true }, { key: AI, label: '財務', member_kind: 'ai', mine: true }, { key: 'x:00000000-0000-4000-8000-000000000001', label: '小華', member_kind: 'human' }]
const w = { signed: true, sends: true, posts: [], here: ['有夥伴', '只有人'] }
const msg = { seq: 1, body: '在嗎', from: MEMBERS[2].key, from_name: '小華', from_kind: 'human', relation: 'other', at: new Date().toISOString() }
const row = id => {
  const withAi = id === '有夥伴'
  return { id, name: id, is_host: w.signed, last_seq: 1, last_at: msg.at, members: withAi ? MEMBERS : MEMBERS.filter(m => m.key !== AI), mine: [...(w.signed ? [{ member: ME, unread: 0 }] : []), ...(withAi ? [{ member: AI, unread: 0 }] : [])] }
}
answers.relay_rooms = () => (w.signed ? { rooms: w.here.map(row), signed: true } : { rooms: [row('有夥伴')], signed: false, reason: 'refresh_failed' })
answers.relay_room_read = q => ({ last_seq: 1, messages: q.since < 1 ? [msg] : [] })
answers.relay_room_post = ({ body }) => { if (!w.sends) throw new Error('auth:signed_out 尚未登入'); w.posts.push(body); return { seq: 2 } }
answers.relay_group = () => ({ confirms: [] })

const { ui, hub, refreshRooms, roomsPace, tabFriend, logs } = await import('../../ui/pages/list/core-roster.mjs')
const { openChat, sendMsg, groupFlow } = await import('../../ui/pages/list/chat-open.mjs')
const states = []
globalThis.__TAURI__.event.emit = async (evt, p) => { if (evt === 'asn:state') states.push(p) }
ui.mode = 'merged'
await resize(1200)
await refreshRooms('boot')

const say = async (id, text) => { await sendMsg(id, text); await settle() }

test('#8710 憑證換不到時，正在看的群組、開著的設定框、打到一半的字都還在', async () => {
  await openChat('room:只有人'); await settle()
  void groupFlow.openManage('只有人')
  groupFlow.state.newName = '打到一半的新名字'
  w.signed = false
  await refreshRooms('timer'); await settle()
  assert.equal(ui.active, 'room:只有人')
  assert.equal(tabFriend('room:只有人')?.nick, '只有人')
  assert.deepEqual([groupFlow.state.view, groupFlow.state.roomId, groupFlow.state.newName, groupFlow.state.host], ['manage', '只有人', '打到一半的新名字', true])
  assert.ok(states.at(-1).friends.some(f => f.id === 'room:只有人'), '分開的視窗也留著')
})

test('#8710 清單只有一部分算失敗，下一次重抓提前', async () => {
  const at = Date.now
  let calls = 0
  const real = answers.relay_rooms
  answers.relay_rooms = () => { calls += 1; return real() }
  try {
    Date.now = () => at() + 45_000
    await roomsPace.tick(); await settle()
    assert.equal(calls, 1)
  } finally { Date.now = at; answers.relay_rooms = real }
})

test('#8710 清單還沒重抓就送出，仍是本人的名義；還換不到憑證就留在沒送到，重送後送出', async () => {
  await openChat('room:有夥伴'); await settle()
  w.sends = false
  await say('room:有夥伴', '我本人說的')
  const left = logs['room:有夥伴'].find(m => m.k === 'unsent')
  assert.ok(left && left.text === '我本人說的' && left.why)
  w.sends = true
  const { unsent } = await import('../../ui/pages/list/core-roster.mjs')
  await unsent.act('room:有夥伴', left.n, 'retry'); await settle()
  assert.equal(w.posts.length, 1)
  assert.equal('from_agent' in w.posts[0], false)
})

test('#8710 換到憑證後，真的不在的群組照樣從名單拿掉、設定框關掉', async () => {
  void groupFlow.openManage('只有人')
  w.signed = true; w.here = ['有夥伴']
  await refreshRooms('timer'); await settle()
  assert.equal(hub.raw('只有人'), null)
  assert.equal(tabFriend('room:只有人'), undefined)
  assert.equal(groupFlow.state.view, '')
})
