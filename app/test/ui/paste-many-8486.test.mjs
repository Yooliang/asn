import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import '../helpers/saved-loc-pane.mjs'
import { DROP_TEXT } from '../../ui/lib/chat/file-drop.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { PICK_MULTI_MAX } from '../../ui/lib/photo/photo.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const settle = async m => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const png = name => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' })
const doc = name => new File(['abc'], name, { type: 'text/plain' })
const FRIEND = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '小寶', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }

function stubImages(m, t) {
  const proto = m.window.HTMLCanvasElement.prototype
  const saved = { getContext: proto.getContext, toBlob: proto.toBlob, toDataURL: proto.toDataURL, bitmap: globalThis.createImageBitmap }
  proto.getContext = () => ({ imageSmoothingQuality: '', drawImage() {} })
  proto.toBlob = cb => { setTimeout(() => cb(new Blob(['x'.repeat(50)], { type: 'image/webp' })), 0) }
  proto.toDataURL = () => 'data:image/webp;base64,AAAA'
  globalThis.createImageBitmap = async () => ({ width: 40, height: 30, close() {} })
  t.after(() => { const { bitmap, ...rest } = saved; Object.assign(proto, rest); globalThis.createImageBitmap = bitmap })
}

let pane = null
const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, ref: el => { pane = el } }) } }

async function open(t, extra = {}) {
  const sent = []
  let hold = false
  const onAttach = (photo, caption, done) => { sent.push({ name: photo.name, caption, done }); if (!hold) done({ ok: true }) }
  const m = mountComponent(Shell, V => V.reactive({ friend: FRIEND, me: { nick: '小明', status: 'online' }, log: [], noBar: true, onAttach, ...extra }))
  stubImages(m, t)
  t.after(() => { for (const s of sent) s.done({ ok: true }); m.unmount() })
  await settle(m)
  return { m, sent, holdOn: () => { hold = true }, bar: () => (m.find('.typing')?.textContent ?? '').trim() }
}

function paste(m, files, { text = '' } = {}) {
  const ev = new m.window.Event('paste', { bubbles: true, cancelable: true })
  const items = files.map(f => ({ kind: 'file', type: f.type, getAsFile: () => f }))
  ev.clipboardData = { types: ['Files'], items: text ? [{ kind: 'string', type: 'text/plain', getAsFile: () => null }, ...items] : items, getData: type => (type === 'text/plain' ? text : '') }
  m.find('textarea').dispatchEvent(ev)
  return ev.defaultPrevented
}
const annots = m => m.document.querySelectorAll('.annot').length

test('#8486 一次貼上三張照片：三張都照順序傳出去，打字框裡的字當第一張的說明，不開標註', { timeout: 20_000 }, async t => {
  const { m, sent } = await open(t)
  await m.trigger(m.find('textarea'), 'input', { value: '工地現況' })
  assert.equal(paste(m, ['一.png', '二.png', '三.png'].map(png), { text: '一.png\n二.png\n三.png' }), true)
  await waitFor(() => sent.length === 3, { what: '三張都送出', timeout: 12_000 })
  assert.deepEqual(sent.map(s => [s.name, s.caption]), [['一.webp', '工地現況'], ['二.webp', ''], ['三.webp', '']])
  assert.equal(annots(m), 0)
})

test('#8486 照片跟文件一起貼上：文件也收，不會悄悄不見', { timeout: 20_000 }, async t => {
  const { m, sent } = await open(t)
  assert.equal(paste(m, [png('一.png'), doc('說明.txt')], { text: '一.png\n說明.txt' }), true)
  await waitFor(() => sent.length === 2, { what: '照片和文件都送出' })
  assert.deepEqual(sent.map(s => s.name), ['一.webp', '說明.txt'])
})

test('#8486 只貼一張：照舊開標註，不直接送', async t => {
  const { m, sent } = await open(t)
  assert.equal(paste(m, [png('一.png')]), true)
  await settle(m)
  assert.equal(annots(m), 1)
  assert.equal(sent.length, 0)
})

test('#8486 貼超過一次的張數上限：跟選檔、拖放同一句話說另外幾張沒送', { timeout: 60_000 }, async t => {
  const { m, sent, bar } = await open(t)
  paste(m, Array.from({ length: PICK_MULTI_MAX + 2 }, (_, i) => png(`${i + 1}.png`)))
  await waitFor(() => /一次最多/.test(bar()), { what: '說另外兩張沒送', timeout: 40_000 })
  assert.equal(sent.length, PICK_MULTI_MAX)
  assert.match(bar(), /一次最多 10 張，另外 2 張沒有送出/)
})

test('#8486 前一批還在傳又貼上好幾張：說還在傳，不插隊也不靜靜丟掉', async t => {
  const { m, sent, bar, holdOn } = await open(t)
  holdOn()
  paste(m, [png('一.png'), png('二.png')])
  await waitFor(() => sent.length === 1, { what: '第一張在傳' })
  assert.equal(paste(m, [png('三.png'), png('四.png')]), true)
  await settle(m)
  assert.equal(bar(), MESSAGES.find(x => x.key === 'photo_busy').text)
  assert.equal(m.findAll('.pend-att').length, 2)
})

test('#8486 終端打字時貼上好幾張：說這裡不能傳檔案，不送出去', async t => {
  const termViewApi = { state: async () => ({ state: 'ok' }), available: async () => true, notices: async () => [], input: async () => ({}), open: async () => ({}), close: async () => ({}), pane: async () => ({}) }
  const { m, sent, bar } = await open(t, { friend: { ...FRIEND, status: 'idle' }, selfNode: 'M1', noBar: false, termViewApi })
  pane.toggleTerm(); await settle(m)
  assert.equal(pane.termCompose, true)
  paste(m, [png('一.png'), png('二.png')])
  await settle(m)
  assert.equal(bar(), DROP_TEXT.term)
  assert.equal(sent.length + m.findAll('.pend-att').length, 0)
})
