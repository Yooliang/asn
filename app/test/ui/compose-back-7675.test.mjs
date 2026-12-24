import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }

function pane(t, props = {}) {
  const calls = []
  const held = { back: null }
  const menuHold = onBack => { held.back = onBack; calls.push('hold'); return () => calls.push('release') }
  const keep = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const { h, reactive } = globalThis.Vue
  const state = reactive({ friend, me: { nick: '我', status: 'online' }, log: [{ k: 'them', t: Date.now(), text: '在嗎', seq: 1 }], noBar: true, menuHold, ...props })
  const m = mountComponent({ setup: () => () => h(ChatPane, { ...state }) })
  const set = async next => { Object.assign(state, next); await m.nextTick() }
  t.after(() => { m.unmount(); keep.unmount() })
  const press = el => { el.dispatchEvent(new m.window.PointerEvent('pointerdown', { bubbles: true })); return m.nextTick() }
  return { m, calls, held, press, set }
}
const plus = m => m.find('.mc-plus')
const emoji = m => m.find('.toolbar [aria-label="表情符號"]')

test('對話的「＋」選單開著：返回鍵只收選單，自己收起來就把那一筆放掉', async t => {
  const { m, calls, held } = pane(t)
  await m.trigger(plus(m), 'click')
  assert.deepEqual(calls, ['hold'])
  held.back()
  await m.nextTick()
  assertNoEl(m, '.toolbar.mc-open')
  assert.deepEqual(calls, ['hold', 'release'])
  await m.trigger(plus(m), 'click')
  await m.trigger(plus(m), 'click')
  assert.deepEqual(calls, ['hold', 'release', 'hold', 'release'])
})

test('表情符號開著：返回鍵收起來；從「＋」打開的跟選單算同一層', async t => {
  const { m, calls, held } = pane(t)
  await m.trigger(plus(m), 'click')
  await m.trigger(emoji(m), 'click')
  assert.ok(m.find('.picker'))
  assert.deepEqual(calls, ['hold'])
  held.back()
  await m.nextTick()
  assertNoEl(m, '.picker')
  assertNoEl(m, '.toolbar.mc-open')
  assert.deepEqual(calls, ['hold', 'release'])
})

test('表情符號開著時碰別的地方就收，碰打字框不收', async t => {
  const { m, calls, press } = pane(t)
  await m.trigger(emoji(m), 'click')
  await press(m.find('textarea'))
  assert.ok(m.find('.picker'))
  assert.deepEqual(calls, ['hold'])
  await press(m.find('.msgs'))
  assertNoEl(m, '.picker')
  assert.deepEqual(calls, ['hold', 'release'])
})

test('換到別的對話、對話收到後面、整個關掉，都把那一筆放掉', async t => {
  const { m, calls, set } = pane(t, { viewActive: true })
  await m.trigger(emoji(m), 'click')
  await set({ friend: { ...friend, id: 'M1/p2', nick: '乙' } })
  assert.deepEqual(calls, ['hold', 'release'])
  await m.trigger(emoji(m), 'click')
  await set({ viewActive: false })
  assert.deepEqual(calls, ['hold', 'release', 'hold', 'release'])
  await set({ viewActive: true })
  await m.trigger(emoji(m), 'click')
  m.unmount()
  assert.deepEqual(calls.slice(4), ['hold', 'release'])
})

test('電腦版沒有返回鍵：表情符號照舊開著，點訊息不收', async t => {
  const { m, press } = pane(t, { menuHold: null })
  await m.trigger(emoji(m), 'click')
  await press(m.find('.msgs'))
  assert.ok(m.find('.picker'))
})
