import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'

const me = { key: '~u:u1', label: '我', member_kind: 'human', mine: true }

function setup(last) {
  const b = { last, reads: [], down: false }
  const call = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [{ id: 'g', name: '專案群', last_seq: b.last, mine: [{ member: '~u:u1', unread: b.last - last }], members: [me] }] }
    if (cmd !== 'relay_room_read') return {}
    b.reads.push(args)
    if (b.down) throw new Error('HTTP 503')
    const messages = []
    for (let s = args.since + 1; s <= b.last && messages.length < args.limit; s++) messages.push({ seq: s, body: `第 ${s} 則`, from: 'W~甲', from_kind: 'ai', at: '2026-12-24T00:00:00Z' })
    return { messages, last_seq: b.last }
  }
  const hub = createRoomHub({ invoke: call, groupApi: createGroupApi(call), selfNode: 'T', windowName: 'w', visible: () => true })
  const seqs = () => hub.st.logs.g.map(e => e.seq)
  return { b, hub, seqs }
}
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

test('#7386 群組開著、離開很久累積 600 則：回來一次就看到最新的，中間不留洞，往上還載得到', async () => {
  const { b, hub, seqs } = setup(100)
  await hub.open('g')
  b.last = 700
  b.reads.length = 0
  await hub.refresh()
  await hub.read('g')
  assert.deepEqual(seqs(), range(651, 700))
  assert.equal(b.reads.length, 1)
  await hub.loadOlder('g')
  assert.deepEqual(seqs(), range(601, 700))
})

test('#7386 落後 200 則以內：照舊接著讀，原來載入的都留著', async () => {
  const { b, hub, seqs } = setup(100)
  await hub.open('g')
  b.last = 250
  await hub.refresh()
  await hub.read('g')
  assert.deepEqual(seqs(), range(51, 250))
})

test('#7386 落後很多但這次讀失敗：原來的訊息還在', async () => {
  const { b, hub, seqs } = setup(100)
  await hub.open('g')
  b.last = 700
  b.down = true
  await hub.refresh()
  assert.equal(await hub.read('g'), false)
  assert.deepEqual(seqs(), range(51, 100))
})
