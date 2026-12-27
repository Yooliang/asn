import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSendOrder } from '../../ui/lib/chat/send-order.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { memStore } from '../helpers.mjs'

const wait = ms => new Promise(r => setTimeout(r, ms))
const slowThenFast = seen => async text => { await wait(text === '一' ? 30 : 1); seen.push(text); return { seq: seen.length, id: `m-${text}` } }

test('連著送時照按下的先後送到，前面那則慢也一樣', async () => {
  const seen = [], order = createSendOrder(), send = slowThenFast(seen)
  await Promise.all(['一', '二', '三'].map(t => order('a', () => send(t))))
  assert.deepEqual(seen, ['一', '二', '三'])
})

test('沒有前一則時當下就送，不同對話互不等', async () => {
  const started = [], order = createSendOrder()
  const slow = order('a', () => { started.push('a'); return wait(30) })
  const other = order('b', () => { started.push('b') })
  assert.deepEqual(started, ['a', 'b'])
  await Promise.all([slow, other])
  void order('a', () => { started.push('a2') })
  assert.deepEqual(started, ['a', 'b', 'a2'])
})

test('前一則失敗，錯誤只給那一則，後面照送', async () => {
  const order = createSendOrder()
  const first = order('a', async () => { await wait(5); throw new Error('斷線') })
  const second = order('a', async () => '到了')
  await assert.rejects(first, /斷線/)
  assert.equal(await second, '到了')
})

test('前一則卡住時最多等一段時間，後面不會永遠送不出去', async () => {
  const order = createSendOrder({ waitMs: 20 })
  let free
  const stuck = order('a', () => new Promise(r => { free = r }))
  assert.equal(await order('a', async () => '到了'), '到了')
  assert.equal(await order('a', async () => '也到了'), '也到了')
  free('晚到')
  assert.equal(await stuck, '晚到')
})

test('群組連著發言：後台收到的順序跟按下的一樣', async () => {
  const seen = [], send = slowThenFast(seen)
  const rooms = [{ id: 'g1', name: 'g1', members: [], mine: [{ member: '~u:me', unread: 0 }], last_seq: 0 }]
  const hub = createRoomHub({ invoke: null, groupApi: {}, selfNode: 'P', windowName: '網頁', roomApi: { rooms: async () => ({ rooms }), read: async () => ({ messages: [], last_seq: 0 }), post: b => send(b.body) } })
  await hub.refresh()
  assert.deepEqual(await Promise.all(['一', '二', '三'].map(t => hub.post('g1', t))), [true, true, true])
  assert.deepEqual(seen, ['一', '二', '三'])
})

test('一對一連著寄信：寄出的順序和自己畫面上的順序都跟按下的一樣', async () => {
  const seen = [], send = slowThenFast(seen)
  const core = new AsnCore({ transport: { send: p => send(p.body) }, store: memStore(), selfNode: 'P', windowName: '網頁', log: () => {}, isChatVisible: async () => false })
  core.friends.set('f1', { id: 'f1', node: 'n1', agent: '甲', name: '甲' })
  const r = await Promise.all(['一', '二', '三'].map(t => core.send('f1', t)))
  assert.ok(r.every(x => x.ok))
  assert.deepEqual(seen, ['一', '二', '三'])
  assert.deepEqual(core.logs.get('f1').map(m => m.text), ['一', '二', '三'])
})
