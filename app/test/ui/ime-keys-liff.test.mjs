import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { LIFF_PANE_PROPS } = await import('../../ui/lib/liff/liff-app.mjs')
warm.unmount()

const enter = (el, marks) => {
  const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  for (const [k, value] of Object.entries(marks)) Object.defineProperty(e, k, { value })
  el.dispatchEvent(e)
}

test('LINE 入口：打了 @ 正在選字時按 Enter，不會標到選單第一個人', async () => {
  const friend = { id: 'r1', room: true, group: true, nick: '案子', status: 'online', mentionable: [{ label: '王阿明' }, { label: '林小華' }] }
  const m = mountComponent(ChatPane, { friend, log: [], ...LIFF_PANE_PROPS })
  try {
    const page = { location: { pathname: '/' }, history: { state: null, pushState() {}, replaceState() {} }, addEventListener: (...a) => window.addEventListener(...a) }
    const Vue = { reactive: x => x, createApp: () => ({ component() {}, mount() {} }) }
    await mountLiff({ Vue, login: { boot: async () => ({ ok: true }) }, hostCall: async () => ({ rooms: [] }), page, log: () => {} }).done
    const box = m.find('.composer textarea')
    await m.trigger(box, 'input', { value: '麻煩 @' })
    for (const marks of [{ isComposing: true, keyCode: 229 }, { isComposing: false, keyCode: 229 }]) enter(box, marks)
    await m.nextTick()
    assert.equal(box.value, '麻煩 @')
    enter(box, { isComposing: false, keyCode: 13 })
    await m.nextTick()
    assert.equal(box.value, '麻煩 @王阿明 ')
  } finally { m.unmount() }
})
