import test from 'node:test'
import assert from 'node:assert/strict'
import { bytesBase64, sendAttachment } from '../../ui/lib/web/web-attach.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const BASE = 'https://relay.example.test'
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3])
const ITEM = { kind: 'image', name: 'a.webp', data: bytesBase64(WEBP) }

const viaWeb = reply => payload => sendAttachment({
  backend: { call: async a => (a === 'attach_init' ? { id: ID, upload_url: `${BASE}/up` } : a === 'room_post' ? { seq: 1, ...reply } : {}) },
  base: BASE, fetchFn: async () => ({ ok: true }),
}, payload, {})

async function rowsAfter(reply) {
  const msgs = []
  const row = () => ({ id: 'g1', name: '小組', last_seq: msgs.length, mine: [{ member: '~u:me', read_seq: 0, unread: 0 }], members: [] })
  const attach = viaWeb(reply)
  const roomApi = {
    rooms: async () => ({ rooms: [row()] }),
    read: async () => ({ messages: [...msgs], last_seq: msgs.length }),
    attach: async p => { msgs.push({ seq: 1, from: '~u:me', body: p.caption, mentions: [], at: new Date(0).toISOString(), from_kind: 'human', trust: 'owner' }); return attach(p) },
  }
  const hub = createRoomHub({ invoke: null, roomApi, groupApi: { confirmList: async () => ({ confirms: [] }) }, selfNode: 'n1', windowName: '', now: () => 0 })
  await hub.open('g1')
  assert.equal(await hub.postAttachment('g1', ITEM, '@小丙 @p01 看這張'), true)
  return hub.view('g1').slice(1).map(e => e.text)
}

test('#7930 傳檔案時點到不在群組的人、超過 8 位、額度用完的 AI：那一則下面各多一行', async () => {
  assert.deepEqual(await rowsAfter({ unmatched: ['小丙'], over_limit: ['a8（甲）', 'a9（甲）'], out_of_cards: ['p01（甲）'] }), [
    '小丙 不在這個群組，這則沒有點到他。',
    '一則最多點名 8 位，a8（甲）、a9（甲） 沒有點到。請再傳一則點他們。',
    'p01（甲） 沒有收到這則，你的額度不夠了。請主人補，補好再傳一次。',
  ])
})

test('#7930 都點得到、舊後台沒有這幾欄：什麼都不多，回應也不多欄位', async () => {
  for (const reply of [{}, { unmatched: [], over_limit: [], out_of_cards: [] }]) assert.deepEqual(await rowsAfter(reply), [])
  assert.deepEqual(Object.keys(await viaWeb({})({ ...ITEM, room: 'g1', caption: '' })), ['seq', 'attachment_id', 'name', 'bytes'])
})
