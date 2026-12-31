import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import '../helpers/saved-loc-pane.mjs'
import { LEFT_CHECKS, LEFT_CHECK_MS, LEFT_CLOSED_TEXT, createLeftWatch } from '../../ui/lib/photo/attach-left.mjs'
import { createSendAttachTo } from '../../ui/lib/photo/attach-send.mjs'
import { LiffApp, createLiffApp } from '../../ui/lib/liff/liff-app.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { startFakeRelay, fid } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const settle = async m => { for (let i = 0; i < 6; i++) await m.nextTick() }
const rest = () => new Promise(r => setTimeout(r, 30))
const fileOf = (name, type = 'text/plain') => new File(['abc'], name, { type })
const friend = { id: 'M1/p1', node: 'M1', agent: 'a1', nick: '夥伴1', engine: 'claude', status: 'idle', partnerId: 'p_' + '1'.repeat(20) }

async function open(t) {
  const calls = []
  let S = null
  const Wrap = {
    components: { ChatPane },
    props: { s: Object },
    setup: () => ({ onAttach: (photo, caption, done, owner, left) => { calls.push({ photo, caption, done, owner, left }) } }),
    template: '<chat-pane v-if="s.show" :friend="s.friend" :log="s.log" :no-bar="true" :active="true" @attach="onAttach"></chat-pane>',
  }
  const m = mountComponent(Wrap, V => ({ s: (S = V.reactive({ show: true, friend, log: [] })) }))
  const saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, bmp: globalThis.createImageBitmap, info: console.info }
  const revoked = []
  let n = 0
  URL.createObjectURL = () => `blob:x-${++n}`
  URL.revokeObjectURL = u => { revoked.push(u) }
  globalThis.createImageBitmap = async () => { throw new Error('打不開') }
  console.info = () => {}
  t.after(() => {
    for (const c of calls) c.done({ ok: true })
    m.unmount()
    URL.createObjectURL = saved.create; URL.revokeObjectURL = saved.revoke; globalThis.createImageBitmap = saved.bmp; console.info = saved.info
  })
  await settle(m)
  const pick = async files => {
    const input = m.find('input[type="file"][multiple]')
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    await m.trigger(input, 'change')
  }
  const reach = n => waitFor(() => calls.length >= n, { what: `送到第 ${n} 個` })
  const close = async () => { S.show = false; await settle(m); assertNoEl(m, '.composer', '對話關掉了') }
  const names = () => calls.map(c => c.photo.name)
  return { m, calls, pick, reach, close, names, revoked }
}

test('#7366 選三個檔案，第 1 個傳送中把對話關掉：另外兩個照樣一個接一個送，都送回原本那個對話', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt'), fileOf('b.txt'), fileOf('c.txt')])
  await w.reach(1)
  assert.deepEqual(w.calls[0].left, ['b.txt', 'c.txt'], '交代後面還有哪幾個')
  await w.close()
  assert.equal(w.calls.length, 1, '上一個還沒好不搶著送')
  const t0 = Date.now()
  w.calls[0].done({ ok: true })
  await w.reach(2)
  assert.ok(Date.now() - t0 < 1000, '沒有畫面要等，馬上接著送')
  await rest()
  assert.equal(w.calls.length, 2, '還是一個一個送')
  w.calls[1].done({ ok: false, error: '網路不穩' })
  await w.reach(3)
  w.calls[2].done({ ok: true })
  await rest()
  assert.deepEqual(w.names(), ['a.txt', 'b.txt', 'c.txt'])
  assert.deepEqual(w.calls.map(c => c.owner), [friend.id, friend.id, friend.id])
  assert.ok(w.calls.every(c => c.photo.data && c.photo.client_id))
})

test('#7366 關掉以後才發現有一張讀不出來：把檔名和原因交出去寫在對話裡，後面的繼續送', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt'), fileOf('壞圖.png', 'image/png'), fileOf('c.txt')])
  await w.reach(1)
  await w.close()
  w.calls[0].done({ ok: true })
  await w.reach(3)
  await rest()
  assert.deepEqual(w.names(), ['a.txt', '壞圖.png', 'c.txt'])
  assert.ok(w.calls[1].photo.lost && !w.calls[1].photo.data)
  assert.equal(w.calls[1].owner, friend.id)
})

test('#7366 讀不出來的那張在關掉以前就知道了、還有別張在傳：關掉時補上那一行；全部傳完才關就不重複說', async t => {
  const w = await open(t)
  await w.pick([fileOf('壞圖.png', 'image/png'), fileOf('b.txt')])
  await w.reach(1)
  assert.deepEqual(w.names(), ['b.txt'], '對話開著時由畫面自己說')
  await w.close()
  assert.deepEqual(w.names(), ['b.txt', '壞圖.png'])
  assert.ok(w.calls[1].photo.lost)

  const v = await open(t)
  await v.pick([fileOf('壞圖.png', 'image/png'), fileOf('b.txt')])
  await v.reach(1)
  v.calls[0].done({ ok: false, error: '網路不穩' })
  await waitFor(() => v.m.findAll('.pend-att[data-state="fail"]').length === 2, { what: '兩個都有結果' })
  await rest()
  await v.close()
  assert.deepEqual(v.names(), ['b.txt'])
})

test('#6129 對話關掉時預覽圖留著、回來還看得到；頁面關閉才放掉', async t => {
  const w = await open(t)
  globalThis.createImageBitmap = () => new Promise(() => {})
  await w.pick([fileOf('a.png', 'image/png'), fileOf('b.png', 'image/png')])
  await settle(w.m)
  await w.close()
  assert.equal(w.revoked.length, 0)
  w.m.window.dispatchEvent(new w.m.window.Event('pagehide'))
  assert.equal(new Set(w.revoked).size, 2)
})

test('#7366 群組沒傳出去的那一行寫得出是哪個檔案；讀不出來的不上傳', async () => {
  const hub = { st: { note: '網路不穩' }, postAttachment: async () => false }
  const got = []
  const send = createSendAttachTo({ hub, getCore: () => null, afterRoomPost: () => {} })
  const r = await send('room:r1', { name: 'b.pdf', data: 'x' }, '', x => got.push(x))
  assert.deepEqual([r.line, got], ['b.pdf（網路不穩）', [{ ok: false, error: '網路不穩' }]])
  hub.postAttachment = async () => { throw new Error('讀不出來的不該上傳') }
  assert.equal((await send('room:r1', { name: '壞圖.png', lost: '讀不出來' }, '')).line, '壞圖.png（讀不出來）')
  hub.postAttachment = async () => true
  assert.equal((await send('room:r1', { name: 'b.pdf', data: 'x' }, '')).line, undefined)
  assert.match(jsSource('ui/pages/list/list.js'), /hub\.noteFail\(roomIdOf\(id\), 'send_failed', r\.line\)/)
})

test('#7366 一對一：傳到一半失敗和讀不出來的，對話裡各留一行寫是哪個檔案；讀不出來的不上傳', async t => {
  const relay = await startFakeRelay({ node: 'T', members: [{ id: 'T', agents: [{ name: 'T-大廳', status: 'idle' }] }, { id: 'W', agents: [{ name: 'W-政策', status: 'idle' }] }] })
  const sent = []
  const transport = { ...httpTransport(relay.url, 'T-大廳'), sendAttachment: async p => { sent.push(p.name); throw new Error('網路不穩') } }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-大廳', isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  t.after(async () => { await core.stop(); await relay.close() })
  await core.start()
  const id = fid('W', 'W-政策')
  assert.deepEqual(await core.sendAttachment(id, { name: 'b.pdf', data: 'UklG' }), { ok: false, error: '網路不穩', noted: true })
  assert.deepEqual(await core.sendAttachment(id, { name: '壞圖.png', lost: '讀不出來' }), { ok: false, error: '讀不出來', noted: true })
  assert.deepEqual(core.logOf(id).slice(-2).map(m => m.text), ['沒有傳出去：b.pdf（網路不穩）', '沒有傳出去：壞圖.png（讀不出來）'])
  assert.deepEqual(sent, ['b.pdf'])
})

test('#7366 LINE 入口：傳到一半回清單、再開別的群組，後面的還是送到原本的群組；失敗只寫在原本那個群組', async () => {
  const room = id => ({ id, name: id, members: [{ member: '~u:a' }, { member: '~u:b' }], mine: [{ member: '~u:a', unread: 0 }], last_seq: 0 })
  const sent = []
  let bad = false
  const hostCall = async (cmd, args) => {
    if (cmd === 'relay_rooms') return { rooms: [room('r1'), room('r2')] }
    if (cmd === 'relay_room_read') return { messages: [] }
    sent.push(args?.payload?.room ?? args?.room)
    if (bad) throw new Error('網路不穩')
    return {}
  }
  const app = createLiffApp({ hostCall, nav: () => {}, log: () => {}, every: () => 1 })
  assert.match(LiffApp.template, /@attach="\(p, cap, done, owner\) => app\.attach\(p, cap, done, owner\)"/)
  await app.go({ kind: 'room', id: 'r1' })
  const owner = app.roomView().friend.id
  await app.go({ kind: 'list' })
  assert.equal(await app.attach({ name: 'b.pdf', kind: 'file', data: 'eA==' }, '', () => {}, owner), true)
  await app.go({ kind: 'room', id: 'r2' })
  bad = true
  assert.equal(await app.attach({ name: 'c.pdf', kind: 'file', data: 'eA==' }, '', () => {}, owner), false)
  assert.deepEqual(sent, ['r1', 'r1'])
  assert.deepEqual([app.state.room, app.state.bar, app.roomView().log.length], ['r2', null, 0])
  await app.go({ kind: 'room', id: 'r1' })
  assert.match(app.roomView().log.at(-1).text, /^沒有傳出去：c\.pdf（/)
  assert.equal(await app.attach({ name: 'd.pdf', kind: 'file', data: 'eA==' }, '', () => {}), false)
  assert.match(app.state.bar.text, /^沒有傳出去：d\.pdf（/)
})

const watcher = () => {
  const w = { open: true, said: [], waits: [], asked: 0 }
  w.watch = createLeftWatch({
    isOpen: async () => { w.asked += 1; return w.open },
    say: (id, names) => { w.said.push([id, names]) },
    wait: ms => new Promise(resolve => w.waits.push({ ms, go: resolve })),
  })
  w.step = async () => { w.waits.splice(0).forEach(x => { assert.equal(x.ms, LEFT_CHECK_MS); x.go() }); for (let i = 0; i < 5; i++) await null }
  return w
}

test('#7366 獨立對話視窗傳到一半關掉：這一個送完後發現視窗不在了，把後面幾個的檔名寫進對話，只寫一次', async () => {
  const w = watcher()
  const end = w.watch.arrived('M1/p1', ['乙.txt', '丙.txt'])()
  await w.step()
  assert.deepEqual([w.said, w.asked], [[], 1], '視窗還開著：在準備下一個')
  w.open = false
  await w.step()
  await end
  await w.step()
  assert.deepEqual(w.said, [['M1/p1', '乙.txt、丙.txt']])
  w.watch.reopened('M1/p1')
  assert.equal(w.said.length, 1)
})

test('#7366 獨立對話視窗：下一個來了、或已經是最後一個，就不寫；別的對話不受影響', async () => {
  const w = watcher()
  const first = w.watch.arrived('M1/p1', ['乙.txt'])()
  const other = w.watch.arrived('M1/p2', ['x.txt'])()
  const last = w.watch.arrived('M1/p1', [])()
  w.open = false
  await w.step()
  await Promise.all([first, other, last])
  assert.deepEqual(w.said, [['M1/p2', 'x.txt']])
})

test('#7366 獨立對話視窗關掉又馬上再開：一開就寫沒送成的那幾個；視窗一直開著就不再問', async () => {
  const w = watcher()
  const done = w.watch.arrived('M1/p1', ['乙.txt'])
  w.watch.reopened('M1/p1')
  assert.deepEqual(w.said, [['M1/p1', '乙.txt']])
  const end = done()
  await w.step()
  await end
  assert.equal(w.said.length, 1)

  const v = watcher()
  const open = v.watch.arrived('M1/p1', ['乙.txt'])()
  for (let i = 0; i < LEFT_CHECKS; i++) await v.step()
  await open
  assert.deepEqual([v.asked, v.waits.length, v.said], [LEFT_CHECKS, 0, []])
  v.watch.reopened('M1/p1')
  v.watch.arrived('M1/p1', [])
  v.watch.reopened('M1/p1')
  assert.deepEqual(v.said, [])
})

test('#7366 接線：名單視窗每收到一個就記住後面有哪幾個，對話視窗重開或不在了就寫；網頁版沒有獨立視窗', () => {
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /const sent = leftFiles\.arrived\(c\.id, c\.left\); await sendAttachTo\(c\.id, /)
  assert.match(list, /token: c\.token, \.\.\.r \}\) \}\); void sent\(\) \}/)
  assert.match(list, /c\.op === 'hello'\) \{ leftFiles\.reopened\(c\.id\);/)
  assert.match(list, /isOpen: async id => \(await windowApi\.openWindows\(\)\)\[0\]\.includes\(id\)/)
  assert.match(list, /say: \(id, names\) => sendAttachTo\(id, \{ name: names, lost: LEFT_CLOSED_TEXT \}, ''\)/)
  assert.ok(LEFT_CLOSED_TEXT)
})
