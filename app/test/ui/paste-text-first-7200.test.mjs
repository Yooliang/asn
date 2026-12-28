import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { pastedFiles } from '../../ui/lib/photo/paste-image.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const png = (name = 'image.png') => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' })
const clip = (file, text = '') => ({
  items: [...(text ? [{ kind: 'string', type: 'text/plain', getAsFile: () => null }] : []), ...(file ? [{ kind: 'file', type: file.type, getAsFile: () => file }] : [])],
  getData: type => (type === 'text/plain' ? text : ''),
})

test('#7200 剪貼簿同時有文字和圖（試算表複製格子）：貼文字', () => {
  for (const text of ['品名\t數量\r\n風扇\t3', '一個字', '標題\nchart.png', '看 https://example.com/a.png 這張']) assert.deepEqual(pastedFiles(clip(png(), text)), [], text)
})

test('#7200 只有圖，或附的文字只是圖檔名、網址：照舊當成圖', () => {
  const file = png('螢幕截圖 1.png')
  for (const text of ['', '  \n', '螢幕截圖 1.png', '假日照片.JPG', 'C:\\照片\\a.png\r\nC:\\照片\\b.png', 'https://example.com/pic?id=3']) assert.deepEqual(pastedFiles(clip(file, text)), [file], text)
})

test('#7200 沒有圖、不是圖的檔案、空的剪貼簿都不攔', () => {
  const pdf = new File(['%PDF'], 'a.pdf', { type: 'application/pdf' })
  for (const data of [clip(null, '一般文字'), clip(pdf), null, undefined, { items: [] }]) assert.deepEqual(pastedFiles(data), [])
})

function paste(m, data) {
  const ev = new m.window.Event('paste', { bubbles: true, cancelable: true })
  ev.clipboardData = data
  m.find('textarea').dispatchEvent(ev)
  return ev.defaultPrevented
}

test('#7200 真的對話窗：試算表的格子交給打字框自己貼、不開標註；純圖才開標註', async t => {
  const keep = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
  const m = mountComponent(ChatPane, { friend, me: { nick: '我', status: 'online' }, log: [], noBar: true })
  t.after(() => { m.unmount(); keep.unmount() })
  assert.equal(paste(m, clip(png(), '品名\t數量')), false)
  await m.nextTick()
  assertNoEl(m.window.document, '.annot')
  assert.equal(paste(m, clip(png())), true)
  await m.nextTick()
  assert.ok(m.window.document.querySelector('.annot'), '標註畫面要開')
})
