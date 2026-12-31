import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPostText, createUnsent } from '../../ui/lib/chat/unsent.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'

const CHAT = 'room:g1'
const row = seq => ({ k: 'me', seq, text: '好' })
const says = (out, log) => out.rows(CHAT, log).map(r => r.text)

function world() {
  const w = { msgs: [], net: 'ok' }
  const group = () => ({ id: 'g1', name: '小組', last_seq: w.msgs.length, is_host: true, external: false, mine: [{ member: '~u:u1', unread: 0 }], members: [{ member: '~u:u1', kind: 'human', label: '我', mine: true }] })
  const invoke = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [group()] }
    if (cmd === 'relay_room_read') return { messages: w.msgs.filter(m => m.seq > args.since), last_seq: w.msgs.length }
    if (args?.action === 'group_confirm_list') return { confirms: [] }
    if (cmd !== 'relay_room_post') return {}
    if (w.net === 'down') throw new Error('relay_room_post 連線失敗')
    const had = w.msgs.find(m => m.key === args.body.client_id)
    if (!had) w.msgs.push({ key: args.body.client_id, seq: w.msgs.length + 1, from: '~u:u1', relation: 'mine', from_kind: 'human', from_label: '我', body: args.body.body, at: '2026-12-25T04:00:00Z' })
    if (w.net === 'reply-lost') throw new Error('relay_room_post 連線失敗')
    return { seq: had?.seq ?? w.msgs.length }
  }
  w.hub = createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: '我的電腦' })
  w.reload = () => w.hub.open('g1', { mark: false })
  w.out = createUnsent({ post: createPostText({ hub: w.hub, getCore: () => null }) })
  w.rows = () => w.out.rows(CHAT, w.hub.view('g1'))
  w.said = text => w.hub.view('g1').filter(m => m.text === text).length
  return w
}

test('#7111 群組：後台收下了、回應掉了，重讀看到那一則之後，「沒有送到」自己收掉，重開也不再出現', async () => {
  const w = world()
  await w.reload()
  w.net = 'reply-lost'
  await w.out.send(CHAT, '收到')
  assert.equal(w.rows().length, 1, '還沒讀回來：不知道有沒有到')
  await w.reload()
  assert.deepEqual([w.said('收到'), w.rows().length], [1, 0])
  assert.deepEqual(w.out.rows(CHAT, []), [], '那一則捲出範圍了也不會再冒出來')
  assert.deepEqual(w.out.saved(), {})
})

test('#7111 群組：第一次真的沒到、同一句再打一次到了，第一次那一則還是寫沒有送到，重開後也一樣', async () => {
  const w = world()
  await w.reload()
  w.net = 'down'
  await w.out.send(CHAT, '好')
  w.net = 'ok'
  await w.out.send(CHAT, '好')
  await w.reload()
  assert.deepEqual([w.said('好'), w.rows().length], [1, 1])
  const again = createUnsent({ post: createPostText({ hub: w.hub, getCore: () => null }) })
  again.restore(w.out.saved().unsent)
  assert.equal(again.rows(CHAT, w.hub.view('g1')).length, 1)
  assert.equal(again.rows(CHAT, [...w.hub.view('g1'), row(9)]).length, 0, '重開後才讀到也認得')
})

test('#7111 群組：同一句連兩則都沒等到回應，後台只收到一則，畫面留一則沒有送到；重送之後兩則都在', async () => {
  const replies = []
  const out = createUnsent({ post: (id, text, o) => { o.after(4); replies.push(o); return new Promise(ok => { o.done = ok }) } })
  const lose = i => { replies[i].done({ ok: false, error: '連線失敗' }) }
  const a = out.send(CHAT, '好'), b = out.send(CHAT, '好')
  lose(0); lose(1)
  await a; await b
  assert.deepEqual(says(out, [row(3), row(5)]), ['好'])
  const left = out.rows(CHAT, [])[0].n
  const retry = out.act(CHAT, left, 'retry')
  replies[2].sent(5)
  replies[2].done({ ok: true })
  await retry
  assert.deepEqual(says(out, [row(3), row(5)]), ['好'], '收下的其實是重送的這一則，另一則才是沒到的')
})

test('#7111 群組：只認自己發的同一句；別人說的同一句、自己說的別句都不算送到', async () => {
  const out = createUnsent({ post: async (id, text, o) => { o.after(4); return { ok: false, error: '連線失敗' } } })
  await out.send(CHAT, '好')
  assert.deepEqual(says(out, [{ ...row(5), k: 'them' }, { ...row(6), text: '好的' }]), ['好'])
  assert.deepEqual(says(out, [row(7)]), [])
})

test('#7111 群組：第一次其實到了，還沒讀回來就按重送又斷線，讀回來之後照樣收掉', async () => {
  const seen = [4, 5]
  const out = createUnsent({ post: async (id, text, o) => { o.after(seen.shift()); return { ok: false, error: '連線失敗' } } })
  await out.send(CHAT, '好')
  await out.act(CHAT, out.rows(CHAT)[0].n, 'retry')
  assert.deepEqual(says(out, [row(5)]), [])
})
