import test from 'node:test'
import assert from 'node:assert/strict'
import { createRoomHub, overLimitNote } from '../../ui/lib/rooms/room-hub.mjs'

const ROOM = 'g1'

test('#7627 一則點名超過 8 位：那一則下面說誰沒點到，其他提醒照樣在、編號不撞', async () => {
  const msgs = []
  const row = { id: ROOM, name: '小組', last_seq: 0, mine: [{ member: '~u:me', read_seq: 0, unread: 0 }], members: [{ key: '~u:me', mine: true, member_kind: 'human', name: '乙', label: '乙' }] }
  const roomApi = {
    rooms: async () => ({ rooms: [{ ...row, last_seq: msgs.length }] }),
    read: async () => ({ messages: [...msgs], last_seq: msgs.length }),
    post: async b => { msgs.push({ seq: 1, from: '~u:me', body: b.body, mentions: [], at: new Date(1_700_000_000_000).toISOString(), from_kind: 'human', trust: 'owner' }); return { seq: 1, mentions: [], unmatched: ['小丙'], over_limit: ['a8（甲）', 'a9（甲）'], out_of_cards: ['a1（甲）'] } },
  }
  let t = 1_700_000_000_000
  const hub = createRoomHub({ invoke: async () => ({}), roomApi, groupApi: { confirmList: async () => ({ confirms: [] }) }, selfNode: 'n1', windowName: '', now: () => ++t })
  await hub.open(ROOM)
  assert.equal(await hub.post(ROOM, '大家看一下'), true)
  const sys = hub.view(ROOM).filter(e => e.k === 'sys')
  assert.deepEqual(sys.map(e => e.text), [
    '小丙 不在這個群組，這則沒有點到他。',
    '一則最多點名 8 位，a8（甲）、a9（甲） 沒有點到。請再傳一則點他們。',
    'a1（甲） 沒有收到這則，你的額度不夠了。請主人補，補好再傳一次。',
  ])
  assert.equal(new Set(sys.map(e => e.id ?? e.rid)).size, 3)
})

test('#7627 舊後台沒有這欄、空的、格式不對：什麼都不多', () => {
  for (const r of [null, {}, { over_limit: [] }, { over_limit: 'a8' }, { over_limit: ['', 3, ' '] }]) assert.equal(overLimitNote(r), null)
})
