import test from 'node:test'
import assert from 'node:assert/strict'
import { createRoomHub, outOfCardsNote } from '../../ui/lib/rooms/room-hub.mjs'

const ROOM = 'g1'
const NOTE = 'p01（甲） 沒有收到這則，你的額度不夠了。請主人補，補好再傳一次。'

function rig(reply) {
  const msgs = []
  const row = { id: ROOM, name: '小組', last_seq: 0, mine: [{ member: '~u:me', read_seq: 0, unread: 0 }], members: [{ key: '~u:me', mine: true, member_kind: 'human', name: '乙', label: '乙' }] }
  const roomApi = {
    rooms: async () => ({ rooms: [{ ...row, last_seq: msgs.length }] }),
    read: async () => ({ messages: [...msgs], last_seq: msgs.length }),
    post: async b => { msgs.push({ seq: msgs.length + 1, from: '~u:me', body: b.body, mentions: [], at: new Date(1_700_000_000_000).toISOString(), from_kind: 'human', trust: 'owner' }); return { seq: msgs.length, mentions: [], ...reply(b.body) } },
  }
  const t = 1_700_000_000_000
  return createRoomHub({ invoke: async () => ({}), roomApi, groupApi: { confirmList: async () => ({ confirms: [] }) }, selfNode: 'n1', windowName: '', now: () => t })
}
const texts = hub => hub.view(ROOM).map(e => (e.k === 'sys' ? `（${e.text}）` : e.text))

test('#7204 點名的 AI 額度用完：那一則下面多一行，後面的話照接', async () => {
  const hub = rig(body => (body.includes('第二題') ? { out_of_cards: ['p01（甲）'] } : {}))
  await hub.open(ROOM)
  for (const body of ['@p01 第一題', '@p01 第二題', '大家好']) assert.equal(await hub.post(ROOM, body), true)
  assert.deepEqual(texts(hub), ['@p01 第一題', '@p01 第二題', `（${NOTE}）`, '大家好'])
})

test('#7204 同一則又點到不在群組的人：兩行都在，編號不撞', async () => {
  const hub = rig(() => ({ unmatched: ['小丙'], out_of_cards: ['p01（甲）', 'p02（甲）'] }))
  await hub.open(ROOM)
  await hub.post(ROOM, '@小丙 @p01 @p02')
  const sys = hub.view(ROOM).filter(e => e.k === 'sys')
  assert.deepEqual(sys.map(e => e.text), ['小丙 不在這個群組，這則沒有點到他。', 'p01（甲）、p02（甲） 沒有收到這則，你的額度不夠了。請主人補，補好再傳一次。'])
  assert.equal(new Set(sys.map(e => e.id ?? e.rid)).size, 2)
})

test('#7204 舊後台沒有這欄、空的、格式不對：什麼都不多', () => {
  for (const r of [null, {}, { out_of_cards: [] }, { out_of_cards: 'p01' }, { out_of_cards: ['', 3, ' '] }]) assert.equal(outOfCardsNote(r), null)
})
