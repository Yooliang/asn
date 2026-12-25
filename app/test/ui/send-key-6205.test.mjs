import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bytesBase64, sendAttachment } from '../../ui/lib/web/web-attach.mjs'
import { roomPostBody, sendBody } from '../../ui/lib/web/web-requests.mjs'
import { createRoomHub, UNSENT_KEEP_MS } from '../../ui/lib/rooms/room-hub.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { memStore } from '../helpers.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const KEY = '0f8fad5b-d9cb-469f-a165-70867728950e'
const BASE = 'https://relay.example.test'
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3])
const mine = [{ member: '~u:me', unread: 0 }]

async function hubWith(post, now = () => 0) {
  const rooms = ['g1', 'g2'].map(id => ({ id, name: id, members: [], mine, last_seq: 0 }))
  const attached = []
  const hub = createRoomHub({ invoke: null, groupApi: {}, selfNode: 'P', windowName: '網頁', now, roomApi: { rooms: async () => ({ rooms }), read: async () => ({ messages: [], last_seq: 0 }), post, attach: async p => { attached.push(p); return { seq: 1 } } } })
  await hub.refresh()
  return { hub, attached }
}

test('#6205 群組發言沒送出去，同一段話再送一次沿用同一個鍵；送成功、換了內容、換了引用、換了群組就是新的一則', async () => {
  const keys = []
  let down = true
  const { hub } = await hubWith(async b => { keys.push(b.client_id); if (down) throw new Error('連線失敗：連不上 ASN，請檢查網路'); return { seq: keys.length } })
  assert.equal(await hub.post('g1', '好'), false)
  assert.equal(await hub.post('g1', '好'), false)
  assert.equal(await hub.post('g2', '好'), false)
  down = false
  assert.equal(await hub.post('g1', '好'), true)
  assert.equal(await hub.post('g1', '好'), true)
  assert.deepEqual([keys[1], keys[3]], [keys[0], keys[0]])
  assert.equal(new Set(keys).size, 3)
  assert.ok(keys.every(k => UUID.test(k)))
  down = true
  await hub.post('g1', '一', { replySeq: 3 })
  await hub.post('g1', '一', { replySeq: 4 })
  await hub.post('g1', '二', { replySeq: 4 })
  assert.equal(new Set(keys.slice(5)).size, 3)
})

test('#6205 沒送出去的那個鍵只留十分鐘：隔很久再說同一句話是新的一則', async () => {
  const keys = []
  let clock = 0
  const { hub } = await hubWith(async b => { keys.push(b.client_id); throw new Error('連線失敗：連不上 ASN，請檢查網路') }, () => clock)
  await hub.post('g1', '好')
  clock = UNSENT_KEEP_MS - 1
  await hub.post('g1', '好')
  clock += UNSENT_KEEP_MS
  await hub.post('g1', '好')
  assert.equal(keys[1], keys[0])
  assert.notEqual(keys[2], keys[0])
})

test('#6205 一對一傳附件：畫面給的鍵經過收發核心還在', async () => {
  const sent = []
  const core = new AsnCore({ transport: { sendAttachment: async p => { sent.push(p); return { id: KEY } } }, store: memStore(), selfNode: 'P', windowName: '網頁', log: () => {}, isChatVisible: async () => false })
  core.friends.set('f1', { id: 'f1', node: 'n1', agent: '甲', name: '甲' })
  assert.equal((await core.sendAttachment('f1', { kind: 'image', name: 'a.webp', data: bytesBase64(WEBP), client_id: KEY })).ok, true)
  assert.equal(sent[0].client_id, KEY)
})

test('#6205 前一則還在送、又送一則一模一樣的：是兩則，鍵不同', async () => {
  const keys = []
  const gates = []
  const { hub } = await hubWith(b => { keys.push(b.client_id); return new Promise(res => { gates.push(() => res({ seq: keys.length })) }) })
  const both = [hub.post('g1', '好'), hub.post('g1', '好')]
  for (const go of gates) go()
  assert.deepEqual(await Promise.all(both), [true, true])
  assert.notEqual(keys[0], keys[1])
})

test('#6205 網頁送出去的寄信與發言：有給鍵就沿用，沒給或格式不對就補一個', () => {
  const forms = [k => sendBody({ payload: { to_node: 'n1', body: 'x', expects_reply: true, client_id: k } }), k => roomPostBody({ body: { room: 'g1', body: 'x', client_id: k } })]
  for (const form of forms) {
    assert.equal(form(KEY).client_id, KEY)
    for (const bad of [undefined, '', 'x', 7]) { const got = form(bad).client_id; assert.match(got, UUID); assert.notEqual(got, bad) }
  }
})

test('#6205 傳附件帶著鍵：群組與一對一都把同一個鍵交給後台；群組中樞照轉', async () => {
  const item = { kind: 'image', name: 'a.webp', data: bytesBase64(WEBP), client_id: KEY }
  const { hub, attached } = await hubWith(async () => ({}))
  assert.equal(await hub.postAttachment('g1', item), true)
  assert.equal(attached[0].client_id, KEY)
  for (const [action, to] of [['room_post', { room: 'g1' }], ['send', { to_node: 'n1' }]]) {
    const calls = []
    const backend = { call: async (a, { body }) => { calls.push([a, body]); return a === 'attach_init' ? { id: KEY, upload_url: `${BASE}/up` } : { seq: 1, id: KEY } } }
    await sendAttachment({ backend, base: BASE, fetchFn: async () => ({ ok: true }) }, { ...item, ...to }, { sendBody })
    const [last, body] = calls.at(-1)
    assert.deepEqual([last, body.client_id, body.attachment_ids], [action, KEY, [KEY]])
  }
})

test('#6205 附件寄出後沒等到回應、按重送：沿用上次傳好的檔，不再上傳一份；後台明確不收才重傳', async () => {
  const KEYS = { room_post: '1f8fad5b-d9cb-469f-a165-70867728950e', send: '2f8fad5b-d9cb-469f-a165-70867728950e' }
  const refused = Object.assign(new Error('bad_attachment'), { status: 400 })
  for (const [action, to] of [['room_post', { room: 'g1' }], ['send', { to_node: 'n1' }]]) {
    const item = { kind: 'image', name: 'a.webp', data: bytesBase64(WEBP), client_id: KEYS[action], ...to }
    const fails = [new Error('連線失敗'), Object.assign(new Error('x'), { status: 503 }), refused]
    const used = []
    let ups = 0
    const backend = { call: async (a, { body }) => {
      if (a === 'attach_init') { ups += 1; return { id: KEY.replace(/^0/, String(ups)), upload_url: `${BASE}/up` } }
      if (a !== action) return {}
      used.push(body.attachment_ids[0])
      const e = fails.shift()
      if (e) throw e
      return { seq: 1, id: KEY }
    } }
    const go = () => sendAttachment({ backend, base: BASE, fetchFn: async () => ({ ok: true }) }, item, { sendBody })
    for (const n of [1, 1, 1]) { await assert.rejects(go()); assert.equal(ups, n) }
    assert.equal((await go()).attachment_id, used[3])
    assert.deepEqual([ups, new Set(used.slice(0, 3)).size, used[3] === used[0]], [2, 1, false])
  }
})
