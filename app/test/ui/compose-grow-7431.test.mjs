import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

const probe = mountComponent({ render: () => null })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const LINE = 22, PAD = 20, BORDER = 2
const CSS_TEXT = `.composer textarea{padding:10px;border:1px solid #000}`
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

async function typed(lines, { supports, maxHeight = '120px', skin = 'aero', then = () => {} }) {
  let props
  const m = mountComponent(ChatPane, V => props = V.reactive({ skin, friend: { id: 'N/p_aaaaaaaaaaaaaaaaaaaa', nick: '小明', status: 'online' }, log: [], noBar: true, opNote: null }), { globals: { CSS: { supports: () => supports } } })
  try {
    await settle(m)
    const style = m.document.createElement('style')
    style.textContent = `${CSS_TEXT}.composer textarea{max-height:${maxHeight}}`
    m.document.head.append(style)
    const el = m.find('.composer textarea')
    const msgs = m.find('.msgs')
    let top = 500
    Object.defineProperty(msgs, 'scrollTop', { configurable: true, get: () => top, set: v => { top = v } })
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => { if (el.style.height === '0px') top = 440; return el.value.split('\n').length * LINE + PAD } })
    await m.trigger(el, 'input', { value: Array.from({ length: lines }, (_, i) => `第 ${i} 行`).join('\n') })
    await settle(m)
    assert.equal(top, 500, '量高度時訊息區被推動，要放回原來的位置')
    then(props)
    await settle(m)
    style.remove()
    return el.style.height
  } finally { m.unmount() }
}

test('#7431 瀏覽器不支援 field-sizing：輸入框照內容量高度，打幾行就長幾行', async () => {
  for (const lines of [1, 3]) assert.equal(await typed(lines, { supports: false }), `${lines * LINE + PAD + BORDER}px`)
})

test('#7431 瀏覽器支援、或那個版面的輸入框本來就是固定高度：不碰 style', async () => {
  assert.equal(await typed(3, { supports: true }), '')
  assert.equal(await typed(3, { supports: false, maxHeight: 'none' }), '')
})

test('#7431 從 LINE 外觀換到別的外觀：LINE 量的高度收掉', async () => {
  assert.notEqual(await typed(3, { supports: true, skin: 'line' }), '')
  assert.equal(await typed(3, { supports: true, skin: 'line', then: p => { p.skin = 'modern' } }), '')
})
