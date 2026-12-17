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

const msg = (text, seq) => ({ k: 'them', t: Date.now(), text, who: '甲', seq })
function pane3(t) {
  const m = mountComponent(ChatPane, { friend, me: { nick: '我', status: 'online' }, log: [msg('第一則', 1), msg('第二則', 2), msg('第三則', 3)], noBar: true })
  t.after(() => m.unmount())
  return m
}
const rows = m => m.findAll('.msgs .msg.has-menu')
const tabs = m => rows(m).map(e => e.getAttribute('tabindex'))

test('#4936 多則訊息只有一則可 Tab（預設最後一則），其餘 tabindex=-1', t => {
  const m = pane3(t)
  assert.equal(rows(m).length, 3)
  assert.deepEqual(tabs(m), ['-1', '-1', '0'])
})

test('#4936 方向鍵上下在訊息間移動焦點並更新可 Tab 的那一則，到底不繞圈', async t => {
  const m = pane3(t)
  rows(m)[2].focus()
  await key(m, rows(m)[2], { key: 'ArrowUp' })
  assert.ok(m.window.document.activeElement === rows(m)[1], '上移一則')
  assert.deepEqual(tabs(m), ['-1', '0', '-1'])
  await key(m, rows(m)[1], { key: 'ArrowDown' })
  assert.ok(m.window.document.activeElement === rows(m)[2], '下移一則')
  await key(m, rows(m)[2], { key: 'ArrowDown' })
  assert.ok(m.window.document.activeElement === rows(m)[2], '最後一則再下不繞回第一則')
  await key(m, rows(m)[2], { key: 'Home' })
  assert.ok(m.window.document.activeElement === rows(m)[0], 'Home 到第一則')
  assert.deepEqual(tabs(m), ['0', '-1', '-1'])
  await key(m, rows(m)[0], { key: 'End' })
  assert.ok(m.window.document.activeElement === rows(m)[2], 'End 到最後一則')
})

test('#4936 方向鍵移到中間那則後 Enter 仍開該則選單，Esc 後焦點回該則且仍是可 Tab 的一則', async t => {
  const m = pane3(t)
  rows(m)[2].focus()
  await key(m, rows(m)[2], { key: 'ArrowUp' })
  await key(m, rows(m)[1], { key: 'Enter' })
  assert.ok(m.find('.msg-menu'), 'Enter 開選單')
  m.window.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await m.nextTick()
  assertNoEl(m, '.msg-menu-layer')
  assert.ok(m.window.document.activeElement === rows(m)[1], '焦點回到第二則')
  assert.deepEqual(tabs(m), ['-1', '0', '-1'])
})

test('#4936 往上載入舊訊息後，記住的那一則仍是可 Tab 的一則', async t => {
  const old1 = msg('更舊一', 0), a = msg('第一則', 1), b = msg('第二則', 2), c = msg('第三則', 3)
  let st
  const m = mountComponent(ChatPane, Vue => (st = Vue.reactive({ friend, me: { nick: '我', status: 'online' }, log: [a, b, c], noBar: true })))
  t.after(() => m.unmount())
  rows(m)[1].focus()
  await m.nextTick()
  assert.deepEqual(tabs(m), ['-1', '0', '-1'])
  st.log = [old1, a, b, c]
  await m.nextTick()
  assert.equal(rows(m).length, 4)
  assert.deepEqual(tabs(m), ['-1', '-1', '0', '-1'], '同一則物件往下移一位，仍可 Tab')
  st.log = [old1, a, c]
  await m.nextTick()
  assert.deepEqual(tabs(m), ['-1', '-1', '0'], '記住的那則被切出視窗時退回最後一則，不會沒有一則可 Tab')
})

test('#4936 新訊息進來不搶正在操作的焦點', async t => {
  const a = msg('第一則', 1), b = msg('第二則', 2), c = msg('第三則', 3)
  let st
  const m = mountComponent(ChatPane, Vue => (st = Vue.reactive({ friend, me: { nick: '我', status: 'online' }, log: [a, b, c], noBar: true })))
  t.after(() => m.unmount())
  rows(m)[1].focus()
  await m.nextTick()
  st.log = [a, b, c, msg('第四則', 4)]
  await m.nextTick()
  assert.ok(m.window.document.activeElement === rows(m)[1], '焦點留在第二則')
  assert.deepEqual(tabs(m), ['-1', '0', '-1', '-1'])
})

test('#4936 方向鍵與 Home／End 移焦點不禁止捲動，目標列在可視區外也要捲進來', async t => {
  const m = pane3(t)
  const seen = []
  for (const el of rows(m)) { const orig = el.focus.bind(el); el.focus = opts => { seen.push(opts); orig(opts) } }
  rows(m)[2].focus()
  seen.length = 0
  await key(m, rows(m)[2], { key: 'Home' })
  assert.ok(m.window.document.activeElement === rows(m)[0], 'Home 到第一則')
  await key(m, rows(m)[0], { key: 'End' })
  assert.ok(m.window.document.activeElement === rows(m)[2], 'End 到最後一則')
  await key(m, rows(m)[2], { key: 'ArrowUp' })
  assert.ok(m.window.document.activeElement === rows(m)[1], '上移一則')
  assert.equal(seen.length, 3)
  assert.ok(seen.every(opts => !opts?.preventScroll), '移焦點不可帶 preventScroll，否則長對話焦點列捲不進可視區')
})
