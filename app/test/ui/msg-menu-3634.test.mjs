import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { draftWithMention, liftLayout, msgMenuItems } from '../../ui/lib/chat/msg-menu.mjs'
import { shellShareText } from '../../ui/shells/android-bridge.mjs'
import { setHost } from '../../ui/lib/core/host.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()

const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const members = Array.from({ length: 14 }, (_, i) => ({ label: `成員${String(i + 1).padStart(2, '0')}`, kind: i < 7 ? 'human' : 'ai' }))
const room = { id: 'room:1', node: '', nick: '測試群', status: 'online', room: true, group: true, mentionable: members }
const at = Date.now()
const theirs = { k: 'them', t: at, text: '登入那一頁的字會被切到', who: '成員01', seq: 7 }

function pane(t, props = {}, shell = null) {
  const keep = mountComponent({ render() { return globalThis.Vue.h('i') } })
  if (shell) keep.window.AsnAndroid = shell
  const m = mountComponent(ChatPane, { friend, me: { nick: '我', status: 'online' }, log: [theirs], noBar: true, ...props })
  t.after(() => { m.unmount(); delete keep.window.AsnAndroid; keep.unmount() })
  return m
}
const bubble = m => m.find('.msgs .msg .m-body')
const keys = m => m.findAll('.msg-menu:not(.msg-menu-sub) .msg-menu-item').map(e => e.dataset.key)
const item = (m, key) => m.find(`.msg-menu-item[data-key="${key}"]`)
const rightClick = m => m.trigger(bubble(m), 'contextmenu')
async function longPress(m, el = bubble(m)) {
  mock.timers.enable({ apis: ['setTimeout'] })
  el.dispatchEvent(new m.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 5, clientY: 5 }))
  mock.timers.tick(500)
  mock.timers.reset()
  el.dispatchEvent(new m.window.PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))
  await m.nextTick()
}
const send = async m => m.trigger(m.find('form.composer'), 'submit')

test('#3634 選單項目：一對一四項、群組多「標記別人」排第二；不能分享時那一項變灰並說明', () => {
  assert.deepEqual(msgMenuItems({ canShare: true }).map(i => i.label), ['回覆', '複製', '選取文字', '分享'])
  assert.deepEqual(msgMenuItems({ room: true, targets: members, canShare: true }).map(i => i.label), ['回覆', '標記別人', '複製', '選取文字', '分享'])
  assert.deepEqual(msgMenuItems({ room: true, targets: [] }).map(i => i.key), ['reply', 'copy', 'select', 'share'])
  assert.equal(msgMenuItems({}).at(-1).why, '這裡不能直接分享，請改用「複製」')
})

test('#3634 打字框補上 @ 那個人；已經有了就不重複', () => {
  assert.equal(draftWithMention('', '宜庭'), '@宜庭 ')
  assert.equal(draftWithMention('看一下', '宜庭'), '@宜庭 看一下')
  assert.equal(draftWithMention('@宜庭 看一下', '宜庭'), '@宜庭 看一下')
})

test('#3634 浮起來的泡泡：放得下就留在原位；貼近底部往上讓出選單；太長的限高；自己的訊息選單靠右', () => {
  const view = { w: 400, h: 800 }, menu = { w: 232, h: 240 }
  const stay = liftLayout({ rect: { left: 60, top: 200, width: 250, height: 80 }, menu, view })
  assert.deepEqual([stay.bubble.top, stay.menu.top, stay.menu.left], [200, 288, 60])
  const low = liftLayout({ rect: { left: 60, top: 700, width: 250, height: 80 }, menu, view })
  assert.deepEqual([low.bubble.top, low.menu.top], [464, 552])
  assert.ok(low.menu.top + menu.h <= view.h - 8, '選單整個在畫面裡')
  const long = liftLayout({ rect: { left: 60, top: 40, width: 250, height: 2000 }, menu, view })
  assert.deepEqual([long.bubble.top, long.bubble.maxHeight, long.menu.top], [8, 536, 552])
  assert.equal(liftLayout({ rect: { left: 130, top: 200, width: 260, height: 40 }, menu, view, mine: true }).menu.left, 158)
})

test('#3634 訊息下面的「回覆」「複製」拿掉了', t => {
  const m = pane(t)
  assertNoEl(m, '.reply-btn')
  assertNoEl(m, '.m-act', '沒有叫醒順序的訊息不該有動作列')
  assertNoEl(m, '.msg-menu-layer', '沒按就沒有選單')
})

test('#3634 電腦右鍵：背景不模糊、那一則標亮；選「回覆」帶出引用列', async t => {
  const m = pane(t)
  bubble(m).dispatchEvent(new m.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 90 }))
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual([m.find('.msg-menu').style.left, m.find('.msg-menu').style.top], ['120px', '90px'], '選單開在游標旁')
  assert.ok(m.find('.msg-menu-layer.is-mouse'))
  assertNoEl(m, '.msg-menu-layer.asn-frost')
  assertNoEl(m, '.msg-lift', '電腦不另外浮一顆泡泡')
  assert.ok(m.find('.msg').classList.contains('menu-on'))
  assert.deepEqual(keys(m), ['reply', 'copy', 'select', 'share'])
  await m.trigger(item(m, 'reply'), 'click')
  assertNoEl(m, '.msg-menu-layer')
  assert.ok(m.find('.reply-bar').textContent.includes('登入那一頁的字會被切到'))
})

test('#3634 手機長按：背景模糊、只浮起泡泡本身（不帶頭像與名字）；放開後那一下點擊不算', async t => {
  const m = pane(t, { friend: room })
  await longPress(m)
  const layer = m.find('.msg-menu-layer')
  assert.ok(layer.classList.contains('is-touch') && layer.classList.contains('asn-frost'))
  assert.ok(layer.querySelector('.msg-lift').textContent.includes('登入那一頁的字會被切到'))
  assertNoEl(layer, '.m-av')
  assertNoEl(layer, '.who')
  assertNoEl(layer, '.l-name')
  assert.ok(!m.find('.msgs:not(.msg-lift-ctx) .msg').classList.contains('menu-on'))
  await m.trigger(bubble(m), 'click')
  assert.ok(m.find('.msg-menu-layer'), '吞掉的點擊不收選單')
  assert.ok(!m.find('.msgs:not(.msg-lift-ctx) .msg').classList.contains('act-on'), '吞掉的點擊不切換動作列')
})

test('#3634 手機「選取文字」：收掉選單、泡泡改成可選取、整段選起來，按「完成」關掉', async t => {
  const m = pane(t)
  await longPress(m)
  await m.trigger(item(m, 'select'), 'click')
  await m.nextTick()
  assertNoEl(m, '.msg-menu')
  assert.ok(m.find('.msg-lift').classList.contains('asn-selectable'))
  await m.trigger(m.find('.msg-menu-done'), 'click')
  assertNoEl(m, '.msg-menu-layer')
})

test('#3634 群組手機「標記別人」：第二層列出全部成員、打字找得到；挑了帶引用與 @ 回打字框、不直接送出', async t => {
  const m = pane(t, { friend: room })
  await longPress(m)
  assert.deepEqual(keys(m), ['reply', 'mention', 'copy', 'select', 'share'])
  await m.trigger(item(m, 'mention'), 'click')
  assert.equal(m.findAll('.msg-menu-member').length, 14)
  await m.trigger(m.find('.msg-menu-search'), 'input', { value: '成員12' })
  assert.deepEqual(m.findAll('.msg-menu-member .msg-menu-label').map(e => e.textContent), ['成員12'])
  await m.trigger(m.find('.msg-menu-member'), 'click')
  assertNoEl(m, '.msg-menu-layer')
  assert.equal(m.find('textarea').value, '@成員12 ')
  assert.ok(m.find('.reply-bar').textContent.includes('成員01'))
  assert.deepEqual(m.emitted('send'), [])
  await send(m)
  const [[text, opts]] = m.emitted('send')
  assert.equal(text, '↩ 回覆 成員01：登入那一頁的字會被切到\n@成員12')
  assert.equal(opts.replySeq, undefined, '帶序號的話後台會再 @ 原作者')
})

test('#3634 群組「回覆」照舊帶序號並 @ 原作者', async t => {
  const m = pane(t, { friend: room })
  await rightClick(m)
  await m.trigger(item(m, 'reply'), 'click')
  await m.trigger(m.find('textarea'), 'input', { value: '收到' })
  await send(m)
  const [[text, opts]] = m.emitted('send')
  assert.equal(text, '↩ 回覆 成員01：登入那一頁的字會被切到\n@成員01 收到')
  assert.equal(opts.replySeq, 7)
})

test('#3634 電腦「標記別人」滑過就在旁邊展開；Esc 先收子選單，再按一次才收選單', async t => {
  const m = pane(t, { friend: room })
  await rightClick(m)
  await m.trigger(item(m, 'mention'), 'pointerenter')
  assert.equal(m.findAll('.msg-menu-sub .msg-menu-member').length, 14)
  assert.equal(m.find('.msg-menu-sub .msg-menu-search').getAttribute('placeholder'), '打字找人')
  const esc = async () => { m.window.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await m.nextTick() }
  await esc()
  assertNoEl(m, '.msg-menu-sub')
  assert.ok(m.find('.msg-menu'))
  await esc()
  assertNoEl(m, '.msg-menu-layer')
})

test('#3634 開著選單時跟返回鍵登記一筆，收起時放掉；返回鍵叫得到收起', async t => {
  const calls = []
  let back = null
  const m = pane(t, { menuHold: onBack => { back = onBack; calls.push('hold'); return () => calls.push('release') } })
  await longPress(m)
  assert.deepEqual(calls, ['hold'])
  back()
  await m.nextTick()
  assertNoEl(m, '.msg-menu-layer')
  assert.deepEqual(calls, ['hold', 'release'])
})

test('#3634 分享走手機外殼；外殼回失敗時畫面講白話', async t => {
  const got = []
  let ok = true
  const shell = { vibrate() {}, shareText: s => { got.push(s); return ok ? '{"ok":true}' : '{"error":"failed","detail":"x"}' } }
  const m = pane(t, {}, shell)
  await rightClick(m)
  assert.equal(item(m, 'share').getAttribute('aria-disabled'), null)
  await m.trigger(item(m, 'share'), 'click')
  assert.deepEqual(got, ['登入那一頁的字會被切到'])
  ok = false
  await rightClick(m)
  await m.trigger(item(m, 'share'), 'click')
  await m.nextTick()
  assert.ok(m.find('.typing').textContent.includes('分享沒有成功'))
})

test('#3634 沒有分享能力時那一項變灰、按了沒事', async t => {
  const m = pane(t)
  await rightClick(m)
  assert.equal(item(m, 'share').getAttribute('aria-disabled'), 'true')
  assert.ok(item(m, 'share').textContent.includes('這裡不能直接分享'))
  await m.trigger(item(m, 'share'), 'click')
  assert.ok(m.find('.msg-menu'), '按灰掉的項目選單不收')
})

test('#3634 外殼太舊沒有分享方法就回 null', () => {
  assert.equal(shellShareText({ AsnAndroid: { vibrate() {} } }), null)
  assert.equal(shellShareText({}), null)
})

const opened = []
setHost({ available: true, invoke: async (cmd, args) => { if (cmd === 'open_link') opened.push(args.url); return null }, listen: async () => () => {}, emit() {} })
const linked = { ...theirs, text: '報價在 https://example.com/quote' }
async function hit(m, el) {
  const e = new m.window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
  el.dispatchEvent(e)
  await m.nextTick()
  return e
}
const press = (m, el) => el.dispatchEvent(new m.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))

test('長按叫出選單，手指放開時底下剛好是網址或選單項目：都不算點到', async t => {
  opened.length = 0
  const m = pane(t, { log: [linked] })
  await longPress(m)
  assert.equal((await hit(m, m.find('.msg-lift a'))).defaultPrevented, true)
  await hit(m, item(m, 'reply'))
  assert.deepEqual(opened, [])
  assert.ok(m.find('.msg-menu-layer'))
  press(m, item(m, 'reply'))
  await hit(m, item(m, 'reply'))
  assertNoEl(m, '.msg-menu-layer')
})

test('浮起來的那一則點網址：交給系統瀏覽器開，不會整頁離開；點字不收選單', async t => {
  opened.length = 0
  const m = pane(t, { log: [linked] })
  await longPress(m)
  press(m, m.find('.msg-lift'))
  await hit(m, m.find('.msg-lift'))
  assert.ok(m.find('.msg-menu-layer'))
  const e = await hit(m, m.find('.msg-lift a'))
  assert.equal(e.defaultPrevented, true)
  assert.deepEqual(opened, ['https://example.com/quote'])
  assertNoEl(m, '.msg-menu-layer')
})
