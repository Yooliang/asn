import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import '../helpers/saved-loc-pane.mjs'
import { createSendAttachTo } from '../../ui/lib/photo/attach-send.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { roomLog } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { sendAttachment } from '../../ui/lib/web/web-attach.mjs'
import { createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { memStore } from '../helpers.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const BASE = 'https://relay.example.test'
const ATT = '0f8fad5b-d9cb-469f-a165-70867728950e'
const AI = '報表（阿華）'
const ROOM = { id: 'room:g1', node: '', nick: '小組', status: 'online', room: true, group: true, mentionable: [{ label: AI, kind: 'ai' }] }
const PAL = { id: 'M1/p1', node: 'M1', agent: 'a1', nick: 'demo', engine: 'claude', status: 'idle', partnerId: 'p_' + '1'.repeat(20) }
const ASK = { k: 'them', text: '要哪一種格式？', t: Date.now() }
const ROOM_QUOTE = `↩ 回覆 ${AI}：要哪一種格式？`
const PAL_QUOTE = '↩ 回覆 demo：要哪一種格式？'
const fileOf = name => new File(['abc'], name, { type: 'text/plain' })
const settle = async m => { for (let i = 0; i < 6; i++) await m.nextTick() }

async function open(t, friend) {
  const log = [friend.room ? { ...ASK, who: AI, seq: 1 } : ASK]
  const m = mountComponent(ChatPane, V => V.reactive({ friend, me: { nick: '我', status: 'online' }, log, noBar: true, active: true }))
  const saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, bmp: globalThis.createImageBitmap, info: console.info }
  const proto = m.window.HTMLCanvasElement.prototype
  const canvas = { getContext: proto.getContext, toBlob: proto.toBlob, toDataURL: proto.toDataURL }
  URL.createObjectURL = () => 'blob:x'
  URL.revokeObjectURL = () => {}
  globalThis.createImageBitmap = async () => ({ width: 40, height: 30, close() {} })
  proto.getContext = () => ({ drawImage() {} })
  proto.toBlob = cb => { setTimeout(() => cb(new Blob(['x'.repeat(50)], { type: 'image/webp' })), 0) }
  proto.toDataURL = () => 'data:image/webp;base64,AAAA'
  console.info = () => {}
  const calls = () => m.emitted('attach').map(([photo, caption, done]) => ({ photo, caption, done }))
  t.after(() => {
    for (const c of calls()) c.done({ ok: true })
    m.unmount()
    Object.assign(proto, canvas)
    URL.createObjectURL = saved.create; URL.revokeObjectURL = saved.revoke; globalThis.createImageBitmap = saved.bmp; console.info = saved.info
  })
  await settle(m)
  const vm = m.container._vnode.component.subTree.component.proxy
  const reach = n => waitFor(() => calls().length >= n, { what: `送到第 ${n} 次` })
  const reply = async text => {
    await m.trigger(m.find('.msg[data-i="0"] .m-body'), 'contextmenu')
    await new Promise(r => setTimeout(r, 5))
    await m.trigger(m.find('.msg-menu-item[data-key="reply"]'), 'click')
    assert.ok(m.find('.reply-bar'))
    vm.draft = text
    await settle(m)
  }
  const pick = async names => {
    const input = m.find('input[type="file"][multiple]')
    Object.defineProperty(input, 'files', { value: names.map(fileOf), configurable: true })
    await m.trigger(input, 'change')
  }
  const answer = async (i, r) => { calls()[i].done(r); await settle(m) }
  const failed = n => waitFor(() => m.findAll('.pend-att[data-state="fail"]').length === n, { what: `${n} 個沒傳出去` })
  const retry = async (at = 0) => { await m.trigger(m.findAll('.pend-att')[at].querySelector('[data-act="retry"]'), 'click') }
  const say = async text => { vm.draft = text; vm.send(); await settle(m); return m.emitted('send').at(-1) }
  return { m, vm, calls, reach, reply, pick, answer, failed, retry, say }
}

for (const [name, friend, quote, seq] of [['群組', ROOM, ROOM_QUOTE, 1], ['一對一', PAL, PAL_QUOTE, undefined]]) {
  const at = friend.room ? `@${AI}` : ''
  test(`#8141 ${name}按回覆再傳檔案：引用和那句話一起送，回覆列收掉，不黏到下一則`, async t => {
    const w = await open(t, friend)
    await w.reply('用這種')
    await w.pick(['說明.txt'])
    await w.reach(1)
    assertNoEl(w.m, '.reply-bar')
    assert.equal(w.calls()[0].caption, `${quote}\n${at ? `${at} ` : ''}用這種`)
    assert.equal(w.calls()[0].photo.reply_to, seq)
    assert.deepEqual(await w.say('另外一件事：明天休假'), ['另外一件事：明天休假'])
  })

  test(`#8141 ${name}按回覆沒打字、只傳檔案：引用照樣跟著`, async t => {
    const w = await open(t, friend)
    await w.reply('')
    await w.pick(['說明.txt'])
    await w.reach(1)
    assert.equal(w.calls()[0].caption, at ? `${quote}\n${at}` : quote)
    assertNoEl(w.m, '.reply-bar')
  })

  test(`#8141 ${name}按回覆再傳截圖標註：引用跟著送，輸入框另外留的字還在、下一則不帶引用`, async t => {
    const w = await open(t, friend)
    await w.reply('先留著的字')
    const blob = new Blob(['x'], { type: 'image/png' })
    w.vm.annot = { blob, name: 'shot.png', busy: false, msg: '' }
    await w.vm.annotDone({ blob, caption: '' })
    await w.reach(1)
    await settle(w.m)
    assert.equal(w.calls()[0].caption, at ? `${quote}\n${at}` : quote)
    assert.equal(w.calls()[0].photo.reply_to, seq)
    assertNoEl(w.m, '.reply-bar')
    assert.equal(w.vm.draft, '先留著的字')
    assert.deepEqual(await w.say(w.vm.draft), ['先留著的字'])
  })
}

test('#8141 傳失敗按重送：引用還在；字還給輸入框時回覆列也一起回來', async t => {
  const w = await open(t, ROOM)
  await w.reply('用這種')
  await w.pick(['說明.txt'])
  await w.reach(1)
  await w.answer(0, { ok: false, error: '網路不穩' })
  await w.failed(1)
  await waitFor(() => w.vm.draft === '用這種', { what: '字還給輸入框' })
  await settle(w.m)
  assert.match(w.m.find('.reply-bar').textContent, /要哪一種格式？/)
  await w.retry()
  await w.reach(2)
  assert.equal(w.calls()[1].caption, `${ROOM_QUOTE}\n@${AI}`)
  assert.equal(w.calls()[1].photo.reply_to, 1)
  assert.deepEqual(await w.say(w.vm.draft), [`${ROOM_QUOTE}\n@${AI} 用這種`, { replySeq: 1 }])
})

test('#8141 截圖標註傳失敗：字和回覆列一起還；重送時引用還在', async t => {
  const w = await open(t, ROOM)
  await w.reply('用這種')
  const blob = new Blob(['x'], { type: 'image/png' })
  w.vm.annot = { blob, name: 'shot.png', busy: false, msg: '' }
  await w.vm.annotDone({ blob, caption: '用這種' })
  await w.reach(1)
  assertNoEl(w.m, '.reply-bar')
  await w.answer(0, { ok: false, error: '網路不穩' })
  await waitFor(() => w.vm.draft === '用這種', { what: '字還給輸入框' })
  await settle(w.m)
  assert.ok(w.m.find('.reply-bar'))
  await w.retry()
  await w.reach(2)
  assert.equal(w.calls()[1].photo.reply_to, 1)
  assert.equal(w.calls()[1].caption, `${ROOM_QUOTE}\n@${AI}`)
})

test('#8141 只傳檔案沒打字而失敗：回覆列不回來，免得黏到下一則；重送仍帶引用', async t => {
  const w = await open(t, ROOM)
  await w.reply('')
  await w.pick(['說明.txt'])
  await w.reach(1)
  await w.answer(0, { ok: false, error: '網路不穩' })
  await w.failed(1)
  await waitFor(() => !w.vm.photoBusy, { what: '這一批處理完' })
  await settle(w.m)
  assertNoEl(w.m, '.reply-bar')
  await w.retry()
  await w.reach(2)
  assert.equal(w.calls()[1].photo.reply_to, 1)
})

test('#8141 一次傳三個：只有第一個送成功的帶引用；前面失敗的由下一個帶，之後重送不再帶一次', async t => {
  const w = await open(t, ROOM)
  await w.reply('用這種')
  await w.pick(['a.txt', 'b.txt', 'c.txt'])
  await w.reach(1)
  await w.answer(0, { ok: false, error: '網路不穩' })
  await w.reach(2)
  await w.answer(1, { ok: true })
  await w.reach(3)
  await w.answer(2, { ok: true })
  await waitFor(() => !w.vm.photoBusy, { what: '這一批處理完' })
  await w.retry()
  await w.reach(4)
  const said = `${ROOM_QUOTE}\n@${AI} 用這種`
  assert.deepEqual(w.calls().map(c => [c.photo.name, c.caption]), [['a.txt', said], ['b.txt', said], ['c.txt', ''], ['a.txt', '']])
  assert.deepEqual(w.calls().slice(1).map(c => c.photo.reply_to), [1, undefined, undefined])
  assert.equal(w.vm.draft, '')
  assertNoEl(w.m, '.reply-bar')
})

test('#8141 沒按回覆就傳檔案：跟以前一樣，不多帶東西', async t => {
  const w = await open(t, ROOM)
  w.vm.draft = '看一下'
  await w.pick(['說明.txt'])
  await w.reach(1)
  assert.deepEqual([w.calls()[0].caption, w.calls()[0].photo.reply_to], ['看一下', undefined])
})

test('#8141 群組一路送到後台：發言帶著被回覆那一則的序號，讀回來看得到引用、內文只剩自己的話', async t => {
  const w = await open(t, ROOM)
  await w.reply('用這種')
  await w.pick(['說明.txt'])
  await w.reach(1)
  const posts = []
  const backend = { call: async (action, { body }) => { if (action === 'room_post') posts.push(body); return action === 'attach_init' ? { id: ATT, upload_url: `${BASE}/up` } : { seq: 2 } } }
  const rooms = [{ id: 'g1', name: '小組', members: [], mine: [{ member: '~u:me', unread: 0 }], last_seq: 1 }]
  const hub = createRoomHub({
    invoke: null, groupApi: {}, selfNode: 'P', windowName: '網頁',
    roomApi: { rooms: async () => ({ rooms }), read: async () => ({ messages: [], last_seq: 1 }), attach: payload => sendAttachment({ backend, base: BASE, fetchFn: async () => ({ ok: true }) }, payload, {}) },
  })
  await hub.refresh()
  const { photo, caption } = w.calls()[0]
  const send = createSendAttachTo({ hub, getCore: () => null, afterRoomPost: () => {} })
  assert.equal((await send('room:g1', photo, caption)).ok, true)
  assert.equal((await send('room:g1', { ...photo, reply_to: undefined, client_id: undefined }, '')).ok, true)
  assert.equal(posts[0].reply_to, 1)
  assert.equal(posts[0].body, `〔檔案〕說明.txt\n${ROOM_QUOTE}\n@${AI} 用這種`)
  assert.equal('reply_to' in posts[1], false)
  const [row] = roomLog([{ seq: 2, from: '~u:me', relation: 'mine', at: '2026-12-25T00:00:00Z', body: posts[0].body, attachments: [{ id: ATT, kind: 'file', name: '說明.txt', mime: 'text/plain', bytes: 3 }] }], ['~u:me'], [], { photos: true })
  assert.equal(w.vm.shownBody(row).text, `@${AI} 用這種`)
  assert.deepEqual(w.vm.msgQuote(row), { author: AI, excerpt: '要哪一種格式？' })
})

test('#8141 一對一一路送到後台：引用在說明裡，回信編號不受群組序號影響', async t => {
  const w = await open(t, PAL)
  await w.reply('用這種')
  await w.pick(['說明.txt'])
  await w.reach(1)
  const sent = []
  const core = new AsnCore({ transport: { sendAttachment: async p => { sent.push(p); return { id: ATT, attachment_id: ATT } } }, store: memStore(), selfNode: 'P', windowName: '網頁', log: () => {}, isChatVisible: async () => false })
  core.friends.set('f1', { id: 'f1', node: 'M1', agent: 'a1', name: 'demo', replyTo: 'mail-1' })
  const { photo, caption } = w.calls()[0]
  assert.equal((await core.sendAttachment('f1', { ...photo, reply_to: 9 }, caption)).ok, true)
  assert.deepEqual([sent[0].caption, sent[0].reply_to], [`${PAL_QUOTE}\n用這種`, 'mail-1'])
  assert.equal(w.vm.shownBody(core.logOf('f1').at(-1)).text, '用這種')
})

test('#8141 LINE 入口在群組回覆時傳檔案：那一則的序號一樣送出去', async () => {
  const sent = []
  const hostCall = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [{ id: 'g1', name: '小組', members: [{ member: '~u:a' }], mine: [{ member: '~u:a', unread: 0 }], last_seq: 0 }] }
    if (cmd === 'relay_room_read') return { messages: [] }
    if (cmd === 'relay_send_attachment') sent.push(args.payload)
    return {}
  }
  const app = createLiffApp({ hostCall, nav: () => {}, log: () => {}, every: () => 1 })
  await app.go({ kind: 'room', id: 'g1' })
  assert.equal(await app.attach({ name: 'a.txt', kind: 'file', data: 'eA==', reply_to: 5 }, `${ROOM_QUOTE}\n用這種`, () => {}), true)
  assert.deepEqual([sent[0].reply_to, sent[0].caption], [5, `${ROOM_QUOTE}\n用這種`])
})
