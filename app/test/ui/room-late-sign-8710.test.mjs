import test from 'node:test'
import assert from 'node:assert/strict'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { ROOM_LOAD_FAIL_TEXT, roomUnread } from '../../ui/lib/mobile/mobile-rooms.mjs'

const ME = '~u:me', AI = 'n1~財務', OTHER = 'x:00000000-0000-4000-8000-000000000001'
const MEMBERS = [
  { key: ME, label: '小明', member_kind: 'human', role: 'owner', mine: true },
  { key: AI, label: '財務', member_kind: 'ai', mine: true },
  { key: OTHER, label: '小華', member_kind: 'human' },
]
const row = (id, keys, { signed = true, last = 1, unread = 0, members = MEMBERS.filter(m => keys.includes(m.key) || m.key === OTHER) } = {}) => ({
  id, name: id, last_seq: last, is_host: signed, ...(members && { members }),
  mine: keys.filter(k => signed || k !== ME).map(member => ({ member, unread: member === ME ? unread : 0 })),
})
const whole = (rooms, more) => ({ rooms, signed: true, ...more })
const part = (rooms, reason = 'refresh_failed') => ({ rooms, signed: false, ...(reason && { reason }) })
const MSG = seq => ({ seq, body: `第 ${seq} 則`, from: OTHER, from_name: '小華', from_kind: 'human', relation: 'other', at: '2026-12-28T00:00:00Z' })

async function opened(answer, over = {}) {
  const w = { answer, posts: [], files: [], reads: [], read: null, post: null }
  w.hub = createRoomHub({
    invoke: async () => null, groupApi: { confirmList: async () => ({ confirms: [] }) }, selfNode: 'n1', windowName: 'w', watched: () => true,
    roomApi: {
      rooms: async () => w.answer,
      post: async b => { w.posts.push(b); if (w.post) throw w.post; return { seq: 9 } },
      attach: async b => { w.files.push(b); return { seq: 9 } },
      read: async q => { w.reads.push(q); if (w.read) return w.read(q); return { last_seq: 1, messages: [MSG(1)] } },
    },
    ...over,
  })
  await w.hub.refresh()
  w.next = async a => { w.answer = a; await w.hub.refresh() }
  return w
}
const ids = w => w.hub.rows().map(r => r.id).sort()
const PHOTO = { kind: 'image', name: 'a.png', data: 'AA==' }

test('#8710 清單只有一部分時，本人的文字和附件都用本人的名義送', async () => {
  for (const first of [[whole([row('g1', [ME, AI])]), part([row('g1', [ME, AI], { signed: false })])], [part([row('g1', [ME, AI], { signed: false })])]]) {
    const w = await opened(first[0])
    if (first[1]) await w.next(first[1])
    assert.equal(await w.hub.post('g1', '我本人說的'), true)
    assert.equal(await w.hub.postAttachment('g1', PHOTO, '照片'), true)
    assert.deepEqual([w.posts.length, w.files.length], [1, 1])
    assert.equal('from_agent' in w.posts[0], false)
    assert.equal('from_agent' in w.files[0], false)
    assert.equal(w.hub.identityOf('g1').key, ME)
  }
})

test('#8710 登入不在了也一樣，有自己的群組不會改用夥伴的名義', async () => {
  for (const reason of ['login_expired', 'not_signed_in', 'read_failed', '']) {
    const w = await opened(part([row('g1', [ME, AI], { signed: false })], reason))
    await w.hub.post('g1', '我本人說的')
    assert.equal('from_agent' in w.posts[0], false, reason)
  }
})

test('#8710 沒有真人成員的舊群組照舊用夥伴說話，清單完整或只有一部分都一樣', async () => {
  const old = signed => row('舊群組', [AI], { signed })
  const w = await opened(whole([old(true)]))
  await w.hub.post('舊群組', '一')
  await w.next(part([old(false)]))
  await w.hub.post('舊群組', '二')
  await w.hub.postAttachment('舊群組', PHOTO)
  assert.deepEqual([...w.posts, ...w.files].map(b => b.from_agent), ['財務', '財務', '財務'])
  assert.deepEqual([w.reads.at(-1).agent, w.reads.at(-1).mark], ['財務', true])
})

test('#8710 舊群組的成員只寫著帳號擁有者時，照舊用夥伴說話', async () => {
  const members = [{ key: '~owner', label: '小明', member_kind: 'human', mine: true }, MEMBERS[1]]
  const w = await opened(part([row('舊群組', [AI], { signed: false, members })]))
  await w.hub.post('舊群組', '一')
  assert.equal(w.posts[0].from_agent, '財務')
})

test('#8710 完整的清單說本人不在裡面時，看得到訊息但不會改用夥伴的名義說話', async () => {
  const w = await opened(whole([row('g1', [AI], { members: MEMBERS })]))
  assert.equal(await w.hub.post('g1', '我本人說的'), false)
  assert.equal(await w.hub.postAttachment('g1', PHOTO), false)
  assert.deepEqual([w.posts, w.files], [[], []])
  assert.equal(await w.hub.read('g1'), true)
  assert.deepEqual([w.reads[0].agent, w.reads[0].mark], ['財務', false])
})

test('#8710 看不出自己在不在群組裡就先不送，說暫時讀不到', async () => {
  const w = await opened(part([row('g1', [AI], { signed: false, members: null })]))
  for (const id of ['g1', '沒列出來的']) {
    assert.equal(await w.hub.post(id, '我本人說的'), false)
    assert.equal(w.hub.st.note, ROOM_LOAD_FAIL_TEXT)
    assert.equal(await w.hub.postAttachment(id, PHOTO), false)
  }
  assert.deepEqual([w.posts, w.files], [[], []])
  await w.next(whole([row('g1', [ME, AI])]))
  assert.equal(await w.hub.post('g1', '我本人說的'), true)
  assert.equal('from_agent' in w.posts[0], false)
})

test('#8710 清單只有一部分時留著上一份：群組、主持人、未讀都在，有新的就更新', async () => {
  const w = await opened(whole([row('g1', [ME, AI], { unread: 2 }), row('只有人', [ME], { unread: 1 })]))
  await w.next(part([row('g1', [ME, AI], { signed: false, last: 5 }), row('新的', [AI], { signed: false })]))
  assert.deepEqual(ids(w), ['g1', '只有人', '新的'].sort())
  assert.deepEqual([w.hub.raw('g1').last_seq, w.hub.raw('g1').is_host, roomUnread(w.hub.raw('g1'))], [5, true, 2])
  assert.deepEqual(w.hub.raw('g1').mine.map(m => m.member), [ME, AI])
  assert.equal(roomUnread(w.hub.raw('只有人')), 1)
  assert.equal(w.hub.missed([]), true)
})

test('#8710 換到憑證後照完整的清單：真的退出的群組會消失，也不再算失敗', async () => {
  const w = await opened(whole([row('g1', [ME, AI]), row('只有人', [ME])]))
  await w.next(part([]))
  assert.deepEqual(ids(w), ['g1', '只有人'].sort())
  await w.next(whole([row('g1', [ME, AI])]))
  assert.deepEqual(ids(w), ['g1'])
  assert.equal(w.hub.missed(['g1']), false)
})

test('#8710 登入真的不在了，只剩這台看得到的群組，不算讀取失敗', async () => {
  for (const reason of ['login_expired', 'not_signed_in']) {
    const w = await opened(whole([row('g1', [ME, AI]), row('只有人', [ME])]))
    await w.next(part([row('g1', [ME, AI], { signed: false })], reason))
    assert.deepEqual(ids(w), ['g1'], reason)
    assert.equal(w.hub.missed([]), false, reason)
  }
})

test('#8710 清單只有一部分時還讀得到新訊息，但不把夥伴標成已讀，執行卡也留著', async () => {
  const w = await opened(whole([row('g1', [ME, AI])]))
  const ask = { id: 'q1', ai: AI, seq: 1, summary: '整理', ask: 1, exec: 1 }
  w.read = q => (q.agent ? { last_seq: 2, messages: [MSG(2)] } : { last_seq: 1, messages: [MSG(1)], my_cards: [{ ai: AI, ask: 1, exec: 1 }], my_card_requests: [ask] })
  await w.hub.read('g1', { force: true })
  assert.deepEqual([w.reads[0].agent, w.reads[0].mark], [null, true])
  await w.next(part([row('g1', [ME, AI], { signed: false, last: 2 })]))
  await w.hub.read('g1', { mark: true })
  assert.deepEqual([w.reads.at(-1).agent, w.reads.at(-1).mark], ['財務', false])
  assert.deepEqual(w.hub.st.logs.g1.map(m => m.seq), [1, 2])
  assert.equal(w.hub.st.myCards.g1.length, 1)
  assert.deepEqual(w.hub.st.cardAsks.g1, [ask])

  w.read = q => ({ last_seq: 2, messages: [MSG(2)], my_cards: [], my_card_requests: [], q })
  await w.next(whole([row('g1', [ME, AI], { last: 2 })]))
  await w.hub.read('g1')
  assert.deepEqual([w.reads.at(-1).agent, w.reads.at(-1).mark], [null, true], '換到憑證後用本人補讀一次')
  assert.deepEqual(w.hub.st.cardAsks.g1, [])
  const n = w.reads.length
  await w.hub.read('g1')
  assert.equal(w.reads.length, n, '補過就不再多讀')
})

test('#8710 只有人的群組在憑證換不到時讀不到，不說你已經不在群組，換到就恢復', async () => {
  const w = await opened(whole([row('只有人', [ME])]))
  await w.hub.read('只有人', { force: true })
  await w.next(part([]))
  w.read = () => { throw new Error('HTTP 403 not_member') }
  assert.equal(await w.hub.read('只有人', { force: true }), false)
  assert.equal(w.hub.st.readErr['只有人'], ROOM_LOAD_FAIL_TEXT)
  w.read = null
  await w.next(whole([row('只有人', [ME])]))
  assert.equal(await w.hub.read('只有人'), true)
  assert.equal(w.hub.st.readErr['只有人'], undefined)
})
