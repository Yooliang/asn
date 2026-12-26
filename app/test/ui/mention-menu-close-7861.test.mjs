import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const ROOM = { id: 'room:r1', room: true, nick: '專案群', status: 'online', mentionable: [{ label: '小明', kind: 'human' }, { label: '小明明（書房）', kind: 'ai' }] }

function open(t, phone) {
  const m = mountComponent(ChatPane, { friend: ROOM, me: { nick: '我', status: 'online' }, log: [], noBar: phone, phone, active: true, enterSends: !phone })
  t.after(() => m.unmount())
  const box = m.find('.composer textarea')
  const type = async text => { box.value = text; box.setSelectionRange(text.length, text.length); await m.trigger(box, 'input'); await m.nextTick() }
  return { m, box, type, names: () => m.findAll('.mention-menu .mention-name').map(e => e.textContent) }
}

for (const phone of [false, true]) {
  test(`#7861 最後一個字是 @名字，按「傳送」：選單跟著收起來，下一句按 Enter 不會變成點名（${phone ? '手機' : '電腦'}）`, async t => {
    const w = open(t, phone)
    await w.type('收到 @小明')
    assert.deepEqual(w.names(), ['小明', '小明明（書房）'])
    await w.m.trigger(w.m.find('.composer'), 'submit')
    await w.m.nextTick()
    assert.deepEqual([w.m.emitted('send'), w.box.value, w.names()], [[['收到 @小明']], '', []])
    await w.m.trigger(w.box, 'keydown', { key: 'Enter' })
    assert.equal(w.box.value, '')
  })
}

test('#7861 離開輸入框就收起選單，點回來接著選', async t => {
  const w = open(t, false)
  await w.type('@小')
  w.box.dispatchEvent(new w.m.window.Event('blur'))
  await w.m.nextTick()
  assert.deepEqual(w.names(), [])
  await w.m.trigger(w.box, 'click')
  assert.deepEqual(w.names(), ['小明', '小明明（書房）'])
})

test('#7861 在選單上按下滑鼠（選人、拉捲軸）不會讓輸入框失去焦點，選得到人', async t => {
  const w = open(t, false)
  await w.type('@小')
  for (const el of [w.m.find('.mention-menu'), w.m.findAll('.mention-menu button')[1]]) {
    const down = new w.m.window.MouseEvent('mousedown', { bubbles: true, cancelable: true })
    el.dispatchEvent(down)
    assert.equal(down.defaultPrevented, true)
  }
  await w.m.trigger(w.m.findAll('.mention-menu button')[1], 'click')
  assert.deepEqual([w.box.value, w.names()], ['@小明明（書房） ', []])
})
