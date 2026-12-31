import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDmState, withPairs } from '../../ui/lib/chat/pair-transport.mjs'
import { bytesBase64, sendAttachment } from '../../ui/lib/web/web-attach.mjs'
import { pairRequest, sendBody } from '../../ui/lib/web/web-requests.mjs'
import { U } from '../fake-relay.mjs'

const ROOM = 'dm-0123456789abcdef0123', OTHER = 'dm-aaaaaaaaaaaaaaaaaaaa', OPEN = { room: ROOM, key: 'u:x' }
const FILE = { to_node: 'W', to_agent: 'W-政策', person: true, kind: 'file', name: 'a.txt', data: 'YWJj', caption: '看這個', client_id: U(5) }
const err = (message, code) => Object.assign(new Error(message), code ? { code } : {})

function wire(answers, on = true) {
  const calls = [], dm = createDmState()
  dm.note({ dm_rooms: on })
  const act = async (action, x) => {
    calls.push([action, x])
    const a = answers[action]
    const v = typeof a === 'function' ? a(x) : a
    if (v instanceof Error) throw v
    return v
  }
  const base = { send: p => act('send', p), sendAttachment: p => act('file', p), pair: act }
  return { calls, dm, t: withPairs(base, { dm, newId: () => U(9) }) }
}

test('#9418 傳檔案：寄進兩人對話，不帶舊的收件位址；回的那封換成序號；開關關著照舊', async () => {
  const w = wire({ pair_open: OPEN, room_read: { messages: [{ seq: 4, legacy_id: U(44) }] }, file: { id: U(7), seq: 6, attachment_id: U(70) } })
  const r = await w.t.sendAttachment({ ...FILE, reply_to: U(44) })
  const { to_node: _n, to_agent: _a, person: _p, ...rest } = FILE
  assert.deepEqual(w.calls, [
    ['pair_open', { node: 'W', agent: 'W-政策' }],
    ['room_read', { room: ROOM, limit: 100, tail: true, mark: false }],
    ['file', { ...rest, room: ROOM, reply_to: 4 }],
  ])
  assert.deepEqual([r.id, r.attachment_id], [U(7), U(70)])
  const off = wire({ file: { id: U(8) } }, false)
  await off.t.sendAttachment(FILE)
  assert.deepEqual(off.calls, [['file', FILE]])
})

test('#9418 剛傳的檔案接著被引用：記得它的序號，不用再找', async () => {
  const w = wire({ pair_open: OPEN, file: { id: U(7), seq: 6 }, room_post: { id: U(8), seq: 7 } })
  await w.t.sendAttachment(FILE)
  await w.t.send({ to_node: 'W', to_agent: 'W-政策', body: '就是這個', reply_to: U(7) })
  assert.deepEqual(w.calls.map(c => c[0]), ['pair_open', 'file', 'pair_open', 'room_post'])
  assert.equal(w.calls.at(-1)[1].reply_to, 6)
})

test('#9418 傳檔案：確定沒寄出才退回舊路，原封不動交過去；不確定的照實說沒寄成', async () => {
  const back = [
    [{ pair_open: err('pair_open HTTP 404 not_found') }, false],
    [{ pair_open: { room: ROOM, key: 'n:T' } }, true],
    [{ pair_open: OPEN, file: p => (p.room ? err('room_post HTTP 403 not_member') : { id: U(8) }) }, false],
    [{ pair_open: OPEN, file: p => (p.room ? err('room_post HTTP 400 bad_attachment') : { id: U(8) }) }, true],
    [{ pair_open: OPEN, file: p => (p.room ? err('尚未登入，無法在群組傳照片或檔案', 'auth:signed_out') : { id: U(8) }) }, true],
    [{ pair_open: OPEN, room_read: err('room_read HTTP 500 internal') }, true, U(44)],
    [{ pair_open: OPEN, room_read: { messages: [] } }, true, U(44)],
  ]
  for (const [answers, on, reply] of back) {
    const item = reply ? { ...FILE, reply_to: reply } : FILE
    const w = wire({ file: { id: U(8) }, ...answers })
    assert.deepEqual(await w.t.sendAttachment(item), { id: U(8) })
    assert.deepEqual([w.calls.at(-1), w.dm.on], [['file', item], on])
  }
  for (const file of [err('照片上傳失敗，請檢查網路後再試'), err('照片上傳失敗（HTTP 403）'), err('room_post HTTP 400 bad_body'), err('room_post 連線失敗：逾時'), err('傳得太頻繁了，請稍後再試'), { attachment_id: U(70) }]) {
    const w = wire({ pair_open: OPEN, file })
    await assert.rejects(w.t.sendAttachment(FILE))
    assert.deepEqual([w.calls.filter(c => c[0] === 'file').length, w.dm.on], [1, true])
  }
})

test('#9418 引用的那封在別的對話：不掛錯，整封走舊路', async () => {
  const w = wire({ pair_open: b => ({ room: b.node === 'X' ? OTHER : ROOM, key: 'u:x' }), room_post: { id: U(7), seq: 3 }, room_read: { messages: [] }, send: { id: U(8) } })
  await w.t.send({ to_node: 'X', body: '一' })
  const wrong = { to_node: 'W', body: '二', reply_to: U(7) }
  await w.t.send(wrong)
  assert.deepEqual(w.calls.slice(2).map(c => c[0]), ['pair_open', 'send'])
  assert.deepEqual(w.calls.at(-1)[1], wrong)
})

test('#9418 沒有傳檔功能的版本，包一層也不會多出來', () => {
  assert.equal('sendAttachment' in withPairs({ send: async () => {} }, { dm: createDmState() }), false)
})

test('#9418 網頁：震動的字由自己組，跟舊路同一句；別的動作不理這個欄位', () => {
  const old = sendBody({ payload: { to_node: 'W', nudge: true, expects_reply: false } })
  const { action, body } = pairRequest({ action: 'room_post', body: { room: ROOM, nudge: true, body: '假的', expects_reply: false } })
  assert.deepEqual([action, body], ['room_post', { room: ROOM, body: old.body, expects_reply: false }])
  assert.throws(() => pairRequest({ action: 'room_post', body: { room: ROOM, nudge: true, expects_reply: true } }), /震動不等回信/)
  assert.deepEqual(pairRequest({ action: 'room_read', body: { room: ROOM, nudge: true } }).body, { room: ROOM })
})

test('#9418 網頁傳檔案：兩人對話要說等回信、把信件編號帶回來；群組照舊', async () => {
  const posts = []
  const backend = { call: async (action, { body }) => {
    if (action === 'attach_init') return { id: U(70), upload_url: 'https://relay.example.test/up' }
    if (action !== 'attach_commit') posts.push([action, body])
    return { id: U(7), seq: 0, duplicate: true }
  } }
  const go = room => sendAttachment({ backend, base: 'https://relay.example.test/relay', fetchFn: async () => ({ ok: true }) }, { room, kind: 'file', name: 'a.txt', data: bytesBase64(new TextEncoder().encode('abc')), client_id: U(5), reply_to: 4 }, { sendBody })
  const pair = await go(ROOM), group = await go('g1')
  assert.deepEqual(posts, [ROOM, 'g1'].map(room => ['room_post', { room, body: '〔檔案〕a.txt', attachment_ids: [U(70)], client_id: U(5), reply_to: 4, ...(room === ROOM ? { expects_reply: true } : {}) }]))
  assert.deepEqual([pair.id, pair.duplicate, 'id' in group], [U(7), true, false])
})
