import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'

const NOW = Date.parse('2026-12-25T03:05:00Z')
const msg = (seq, body, min = seq) => ({ seq, from: 'x:r1', relation: 'other', from_kind: 'human', from_label: '小美', body, at: new Date(NOW + (min - 3) * 60_000).toISOString() })
const room = last => ({ id: 'g1', name: '財務小組', last_seq: last, is_host: false, external: false, mine: [{ member: '~u:u1', unread: 0 }], members: [
  { key: '~u:u1', label: '牧陽', member_kind: 'human', mine: true }, { key: 'x:r1', label: '小美', member_kind: 'human' }] })

function boot(messages) {
  let down = false
  const invoke = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [room(messages.at(-1)?.seq ?? 0)] }
    if (cmd !== 'relay_room_read') return {}
    if (down) throw new Error('relay_room_read HTTP 503 連不上')
    return { messages: messages.filter(m => m.seq > args.since), last_seq: messages.at(-1)?.seq ?? 0 }
  }
  const hub = createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: '我的電腦', now: () => NOW })
  const read = async () => { await hub.refresh(); await hub.read('g1', { force: true }) }
  return { hub, read, down: v => { down = v }, texts: () => hub.view('g1').map(e => (e.k === 'sys' ? 'X' : e.text)) }
}

test('沒有傳出去那一行留在當時的位置，之後的訊息排在它下面', async () => {
  const messages = [msg(1, '一'), msg(2, '二')]
  const h = boot(messages)
  await h.read()
  h.hub.noteFail('g1', 'send_failed', '空間滿了')
  assert.deepEqual(h.texts(), ['一', '二', 'X'])
  messages.push(msg(3, '三'))
  await h.read()
  h.hub.noteFail('g1', 'send_failed', '空間滿了')
  messages.push(msg(4, '四'))
  await h.read()
  assert.deepEqual(h.texts(), ['一', '二', 'X', '三', 'X', '四'])
})

test('當時還沒讀到任何訊息：之後讀到了排在當時最後一則下面', async () => {
  const messages = [msg(1, '一'), msg(2, '二')]
  const h = boot(messages)
  h.down(true)
  await h.read()
  h.hub.noteFail('g1', 'send_lost', '連不上')
  assert.deepEqual(h.texts(), ['X'])
  messages.push(msg(5, '五'))
  h.down(false)
  await h.read()
  assert.deepEqual(h.texts(), ['一', '二', 'X', '五'])
})

test('點名對不到人的那一行：那則訊息還沒讀到時排在最後，讀到了跟著它', async () => {
  const messages = [msg(1, '一')]
  const h = boot(messages)
  await h.read()
  h.hub.st.notices.g1 = [{ seq: 2, names: '小華', t: NOW }]
  assert.deepEqual(h.texts(), ['一', 'X'])
  messages.push(msg(2, '二'), msg(3, '三'))
  await h.read()
  assert.deepEqual(h.texts(), ['一', '二', 'X', '三'])
})

test('訊息很多、又有好幾行沒有傳出去：每一行的位置只算一次', () => {
  const h = boot([])
  let looks = 0
  h.hub.st.logs.g1 = Array.from({ length: 300 }, (_, i) => ({ k: 'msg', text: `第 ${i + 1} 則`, t: NOW, get seq() { looks += 1; return i + 1 } }))
  h.hub.st.notices.g1 = Array.from({ length: 5 }, (_, i) => ({ seq: null, after: (i + 1) * 50, fail: { key: 'send_failed', text: '空間滿了', n: i + 1 }, t: NOW }))
  const rows = h.hub.view('g1')
  assert.equal(rows.length, 305)
  assert.equal(rows[50].k, 'sys')
  assert.ok(looks <= 300 * 5, `看了 ${looks} 次`)
})
