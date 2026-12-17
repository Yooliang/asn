import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const theirs = { k: 'them', t: Date.now(), text: '只用鍵盤也要回覆得到這一則', who: '甲', seq: 7 }

function pane(t) {
  const m = mountComponent(ChatPane, { friend, me: { nick: '我', status: 'online' }, log: [theirs], noBar: true })
  t.after(() => m.unmount())
  return m
}
const row = m => m.find('.msgs .msg')
const key = async (m, el, init) => { el.dispatchEvent(new m.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); await m.nextTick() }

test('#4582 有選單的訊息列可 Tab 聚焦，畫面上不出現「回覆」「複製」字', t => {
  const m = pane(t)
  assert.equal(row(m).getAttribute('tabindex'), '0')
  assert.equal(row(m).getAttribute('aria-haspopup'), 'menu')
  assertNoEl(m, '.reply-btn')
})

test('#4582 聚焦訊息按 Enter 開選單，方向鍵走項目，Esc 收起後焦點回到那一則', async t => {
  const m = pane(t)
  row(m).focus()
  await key(m, row(m), { key: 'Enter' })
  assert.ok(m.find('.msg-menu'), 'Enter 開選單')
  assert.deepEqual(m.findAll('.msg-menu-item').map(e => e.dataset.key), ['reply', 'copy', 'select', 'share'])
  await new Promise(r => setTimeout(r, 0))
  const panel = m.find('.msg-menu')
  await key(m, panel, { key: 'ArrowDown' })
  assert.equal(m.window.document.activeElement.dataset.key, 'reply')
  await key(m, m.window.document.activeElement, { key: 'ArrowDown' })
  assert.equal(m.window.document.activeElement.dataset.key, 'copy')
  await key(m, m.window.document.activeElement, { key: 'ArrowUp' })
  assert.equal(m.window.document.activeElement.dataset.key, 'reply')
  m.window.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await m.nextTick()
  assertNoEl(m, '.msg-menu-layer')
  assert.ok(m.window.document.activeElement === row(m), '焦點回到訊息列')
})

test('#4582 Shift+F10 與選單鍵也開選單；一般按鍵與內層按鈕的 Enter 不誤開', async t => {
  const m = pane(t)
  row(m).focus()
  await key(m, row(m), { key: 'a' })
  assertNoEl(m, '.msg-menu-layer')
  await key(m, row(m), { key: 'F10', shiftKey: true })
  assert.ok(m.find('.msg-menu'), 'Shift+F10 開選單')
  m.window.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await m.nextTick()
  await key(m, row(m), { key: 'ContextMenu' })
  assert.ok(m.find('.msg-menu'), '選單鍵開選單')
})

test('#4582 選單剛開焦點在選單本身時按方向鍵上，焦點在最後一個可選項目', async t => {
  const m = pane(t)
  row(m).focus()
  await key(m, row(m), { key: 'Enter' })
  assert.ok(m.find('.msg-menu'), 'Enter 開選單')
  await new Promise(r => setTimeout(r, 0))
  const panel = m.find('.msg-menu')
  await key(m, panel, { key: 'ArrowUp' })
  assert.equal(m.window.document.activeElement.dataset.key, 'select')
})

test('#4582 對訊息列內層元素送 Enter 不開選單', async t => {
  const m = pane(t)
  const body = row(m).querySelector('.m-body')
  assert.ok(body, '訊息內文存在')
  await key(m, body, { key: 'Enter' })
  assertNoEl(m, '.msg-menu-layer')
})

test('#4582 在訊息內文外（名字）按右鍵或長按，訊息選單不開、原生右鍵不被擋', async t => {
  const m = pane(t)
  const avatar = row(m).querySelector('.who-name')
  assert.ok(avatar, '名字存在')
  const menu = new m.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
  avatar.dispatchEvent(menu)
  await m.nextTick()
  assert.equal(menu.defaultPrevented, false, '原生右鍵不被擋')
  assertNoEl(m, '.msg-menu-layer')
  mock.timers.enable({ apis: ['setTimeout'] })
  avatar.dispatchEvent(new m.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 5, clientY: 5 }))
  mock.timers.tick(500)
  mock.timers.reset()
  avatar.dispatchEvent(new m.window.PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))
  await m.nextTick()
  assertNoEl(m, '.msg-menu-layer')
})
