import test from 'node:test'
import assert from 'node:assert/strict'
import { clipboardImage, emptyPaste } from '../../ui/lib/photo/clipboard-image.mjs'
import { assertNoEl } from '../helpers/render.mjs'
import { P, backend, mountPane, settle } from '../helpers/saved-loc-pane.mjs'

const png = new Blob(['x'], { type: 'image/png' })
const clip = (...items) => ({ reads: 0, async read() { this.reads++; return items.map(types => ({ types, getType: async t => (t === 'image/png' ? png : new Blob(['字'], { type: t })) })) } })
const withPane = async (clipboard, run) => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const m = await mountPane(backend(), [], { log: [{ k: 'them', text: '在嗎', t: 1, id: 'm1' }], globals: { ResizeObserver: class { observe() {} disconnect() {} } } })
  const nav = globalThis.navigator
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: Object.create(nav, { clipboard: { value: clipboard } }) })
  try { await run(m) } finally { m.unmount(); if (had) Object.defineProperty(globalThis, 'navigator', had); else delete globalThis.navigator }
}
const paste = async (m, data) => {
  const ev = new m.window.Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(ev, 'clipboardData', { value: data })
  m.find('textarea[aria-label="輸入訊息"]').dispatchEvent(ev)
  await settle(m)
}
const EMPTY = { items: [], types: [] }

test('貼上時什麼都沒交出來（Linux）：去剪貼簿拿圖片，打開標註畫面', async () => {
  const c = clip(['text/html', 'image/png'])
  await withPane(c, async m => {
    await paste(m, EMPTY)
    assert.equal(c.reads, 1)
    assert.ok(m.document.querySelector('.annot') !== null, '標註畫面')
  })
})

test('貼文字、交得出圖片的平台：不去讀剪貼簿', async () => {
  const c = clip(['image/png'])
  await withPane(c, async m => {
    await paste(m, { items: [{ kind: 'string', type: 'text/plain' }], types: ['text/plain'] })
    assert.equal(c.reads, 0)
    assertNoEl(m.document, '.annot')
    await paste(m, { items: [{ kind: 'file', type: 'image/png', getAsFile: () => png }], types: ['Files'] })
    assert.equal(c.reads, 0)
    assert.ok(m.document.querySelector('.annot') !== null, '標註畫面')
  })
})

test('讀剪貼簿的時候換了對話：圖片不會跑到別人的對話裡', async () => {
  let give
  await withPane({ read: () => new Promise(r => { give = () => r([{ types: ['image/png'], getType: async () => png }]) }) }, async m => {
    await paste(m, EMPTY)
    P.friend = { ...P.friend, id: 'M1/p2', partnerId: `p_${'b'.repeat(20)}` }
    await settle(m)
    give()
    await settle(m)
    assertNoEl(m.document, '.annot')
  })
})

test('剪貼簿沒有圖片、不給讀、沒有這個功能：安靜不動', async () => {
  assert.equal(await clipboardImage(clip(['text/plain'])), null)
  assert.equal(await clipboardImage(null), null)
  assert.equal(emptyPaste(null), false)
  await withPane({ read: async () => { throw new Error('不允許') } }, async m => {
    await paste(m, EMPTY)
    assertNoEl(m.document, '.annot')
  })
})
