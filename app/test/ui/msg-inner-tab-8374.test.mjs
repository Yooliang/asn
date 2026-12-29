import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const voice = { state: { tts: { key: null, phase: 'idle', error: '' } }, speak() {} }
const msg = (text, seq) => ({ k: 'them', t: Date.now(), text, who: '甲', seq })

function pane(t) {
  const m = mountComponent(ChatPane, { friend, me: { nick: '我', status: 'online' }, log: [msg('第一則', 1), msg('第二則', 2), msg('第三則', 3)], noBar: true, speakApi: voice })
  t.after(() => m.unmount())
  return m
}
const rows = m => m.findAll('.msgs .msg.has-menu')
const spkTabs = m => rows(m).map(r => r.querySelector('.spk')?.getAttribute('tabindex'))

test('#8374 喇叭鈕只在可 Tab 的那一則進 Tab 順序，其餘 tabindex=-1', t => {
  const m = pane(t)
  assert.deepEqual(spkTabs(m), ['-1', '-1', '0'])
})

test('#8374 方向鍵移到別則後，喇叭鈕跟著換那一則進 Tab 順序', async t => {
  const m = pane(t)
  rows(m)[2].focus()
  rows(m)[2].dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
  await m.nextTick()
  assert.deepEqual(spkTabs(m), ['-1', '0', '-1'])
  const btn = rows(m)[1].querySelector('.spk')
  btn.focus()
  assert.ok(m.window.document.activeElement === btn, '滑鼠與程式聚焦照舊')
})

test('#8641 內文單號連結只在可 Tab 的那一則進 Tab 順序，其餘 tabindex=-1，方向鍵後跟著換', async t => {
  const m = mountComponent(ChatPane, { friend, me: { nick: '我', status: 'online' }, log: [msg('看 Yooliang/asn#101', 1), msg('看 Yooliang/asn#102', 2), msg('看 Yooliang/asn#103', 3)], noBar: true, speakApi: voice })
  t.after(() => m.unmount())
  const refTabs = () => rows(m).map(r => r.querySelector('.msg-ref')?.getAttribute('tabindex'))
  assert.deepEqual(refTabs(), ['-1', '-1', '0'])
  rows(m)[2].focus()
  rows(m)[2].dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
  await m.nextTick()
  assert.deepEqual(refTabs(), ['-1', '0', '-1'])
  const ref = rows(m)[0].querySelector('.msg-ref')
  ref.focus()
  assert.ok(m.window.document.activeElement === ref, '滑鼠與程式聚焦照舊')
})
