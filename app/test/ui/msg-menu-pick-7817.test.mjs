import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { draftWithMention, selectedIn } = await import('../../ui/lib/chat/msg-menu.mjs')
probe.unmount()

const FRIEND = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const LOG = [
  { k: 'them', t: Date.now() - 5000, text: '第一則的說明文字', who: '甲', seq: 7 },
  { k: 'them', t: Date.now(), text: '第二則的前半\n\n第二則的後半', who: '甲', seq: 8 },
]

function open(t) {
  const m = mountComponent(ChatPane, { friend: FRIEND, me: { nick: '我', status: 'online' }, log: LOG, noBar: true, active: true })
  const nav = m.window.navigator, had = Object.getOwnPropertyDescriptor(nav, 'clipboard')
  const copied = []
  Object.defineProperty(nav, 'clipboard', { value: { writeText: async s => { copied.push(s) } }, configurable: true })
  t.after(() => { if (had) Object.defineProperty(nav, 'clipboard', had); else delete nav.clipboard; m.window.getSelection().removeAllRanges(); m.unmount() })
  const bodies = m.findAll('.msgs .m-body')
  const textOf = (el, words) => { const w = m.document.createTreeWalker(el, 4); let n; while ((n = w.nextNode())) if (n.textContent.includes(words)) return [n, n.textContent.indexOf(words)]; return assert.fail(words) }
  const select = (a, b) => {
    const r = m.document.createRange()
    r.setStart(...a); r.setEnd(...b)
    m.window.getSelection().removeAllRanges(); m.window.getSelection().addRange(r)
  }
  const copy = async (i, kind = 'mouse', between = () => {}) => {
    const el = bodies[i]
    el.dispatchEvent(Object.assign(new m.window.MouseEvent('pointerdown', { bubbles: true, button: kind === 'mouse' ? 2 : 0 }), { pointerType: kind, pointerId: 1, isPrimary: true }))
    between()
    el.dispatchEvent(new m.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 10, clientY: 10 }))
    await m.nextTick()
    await m.trigger(m.document.querySelector('.msg-menu-item[data-key="copy"]'), 'click')
    await new Promise(r => setTimeout(r, 0))
    return copied.at(-1)
  }
  const key = async i => {
    const row = bodies[i].closest('.msg')
    row.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }))
    await m.nextTick()
    await m.trigger(m.document.querySelector('.msg-menu-item[data-key="copy"]'), 'click')
    await new Promise(r => setTimeout(r, 0))
    return copied.at(-1)
  }
  return { m, bodies, textOf, select, copy, key }
}

test('#7817 選了這則裡的幾個字：右鍵「複製」只複製那幾個字', async t => {
  const w = open(t)
  const [n, at] = w.textOf(w.bodies[0], '說明')
  w.select([n, at], [n, at + 2])
  assert.equal(await w.copy(0), '說明')
})

test('#7817 連按三下選一段，選取的尾巴落在這則外面但沒帶到別的字：還是只複製那一段', async t => {
  const w = open(t)
  const [n, at] = w.textOf(w.bodies[1], '第二則的後半')
  const r = [w.bodies[1].parentNode, [...w.bodies[1].parentNode.childNodes].indexOf(w.bodies[1]) + 1]
  w.select([n, at], r)
  assert.equal(await w.copy(1), '第二則的後半')
  const head = [w.bodies[1].parentNode, [...w.bodies[1].parentNode.childNodes].indexOf(w.bodies[1])]
  const [f, k] = w.textOf(w.bodies[1], '第二則的前半')
  w.select(head, [f, k + 3])
  assert.equal(await w.copy(1), '第二則')
})

test('#7817 瀏覽器連按三下會在尾巴多帶空行：複製時去掉', t => {
  const w = open(t)
  const [n, at] = w.textOf(w.bodies[0], '說明')
  w.select([n, at], [n, at + 2])
  const range = w.m.window.getSelection().getRangeAt(0)
  const selection = { isCollapsed: false, rangeCount: 1, getRangeAt: () => range, toString: () => '說明\n\n' }
  assert.equal(selectedIn(w.bodies[0], { getSelection: () => selection }), '說明')
})

test('#7817 連按三下選最後一段，尾巴落在下一則內文的開頭：中間的名字沒有被選到，還是只複製那一段', t => {
  const w = open(t)
  const [n, at] = w.textOf(w.bodies[0], '說明'), [b] = w.textOf(w.bodies[1], '第二則的前半')
  w.select([n, at], [b, 0])
  const range = w.m.window.getSelection().getRangeAt(0)
  assert.notEqual(range.toString().trim(), '說明文字', '範圍裡夾著下一則的名字與時間')
  const seen = text => selectedIn(w.bodies[0], { getSelection: () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => range, toString: () => text }) })
  assert.equal(seen('說明文字\n\n'), '說明文字')
  assert.equal(seen('說明文字\n\n第二則'), '')
  const inside = w.m.document.createRange()
  inside.selectNodeContents(w.bodies[1])
  assert.equal(selectedIn(w.bodies[1], { getSelection: () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => inside, toString: () => '第二則的前半' }) }), '第二則的前半', '都在這則裡，夾著選不到的字（像程式碼的複製鈕）也算')
})

test('#7817 Mac 按右鍵時瀏覽器自己選起一個詞：按下去之前沒選字，照舊複製整則', async t => {
  const w = open(t)
  const [n, at] = w.textOf(w.bodies[0], '說明')
  const word = () => w.select([n, at], [n, at + 2])
  assert.equal(await w.copy(0, 'mouse', word), LOG[0].text)
  assert.equal(await w.copy(0), '說明', '按下去之前就選好的照樣只複製那幾個字')
  w.m.window.getSelection().removeAllRanges()
  assert.equal(await w.copy(1), LOG[1].text)
})

test('#7817 用鍵盤開選單：也只複製選到的字', async t => {
  const w = open(t)
  const [n, at] = w.textOf(w.bodies[0], '說明')
  w.select([n, at], [n, at + 2])
  assert.equal(await w.key(0), '說明')
  w.m.window.getSelection().removeAllRanges()
  assert.equal(await w.key(0), LOG[0].text)
})

test('#7817 沒有選字、選到別則、跨到兩則、手機長按：照舊複製整則', async t => {
  const w = open(t)
  const whole = LOG[0].text
  w.m.window.getSelection().removeAllRanges()
  assert.equal(await w.copy(0), whole)
  const [a, i] = w.textOf(w.bodies[0], '說明'), [b, j] = w.textOf(w.bodies[1], '前半')
  w.select([b, j], [b, j + 2])
  assert.equal(await w.copy(0), whole)
  w.select([a, i], [b, j + 2])
  assert.equal(await w.copy(0), whole)
  assert.equal(await w.copy(1), LOG[1].text)
  w.select([a, i], [a, i + 2])
  assert.equal(await w.copy(0, 'touch'), whole)
})

test('#7817 標記別人：草稿裡只有名字更長的那一位時會補上，已經有這一位就不重複', () => {
  const targets = [{ label: '王小明' }, { label: '王小明華' }]
  assert.equal(draftWithMention('@王小明華 看一下', '王小明', targets), '@王小明 @王小明華 看一下')
  assert.equal(draftWithMention('@王小明 @王小明華 看一下', '王小明', targets), '@王小明 @王小明華 看一下')
  assert.equal(draftWithMention('@王小明 看一下', '王小明華', targets), '@王小明華 @王小明 看一下')
  assert.equal(draftWithMention('請@王小明，看一下', '王小明', targets), '請@王小明，看一下')
})

test('#7817 群組裡從選單標記：成員名單帶得進去，名字開頭一樣的那一位標得上', async t => {
  const room = { id: 'room:r1', room: true, nick: '專案群', status: 'online', mentionable: [{ label: '小助手', kind: 'human' }, { label: '小助手（書房電腦）', kind: 'ai' }] }
  const m = mountComponent(ChatPane, { friend: room, me: { nick: '我', status: 'online' }, log: [{ k: 'them', t: Date.now(), text: '大家看一下', who: '小助手（書房電腦）', seq: 3 }], noBar: true, active: true })
  t.after(() => m.unmount())
  const vm = m.container._vnode.component.subTree.component.proxy
  const el = m.find('.msgs .m-body')
  const pick = async label => {
    el.dispatchEvent(Object.assign(new m.window.MouseEvent('pointerdown', { bubbles: true, button: 2 }), { pointerType: 'mouse', pointerId: 1, isPrimary: true }))
    el.dispatchEvent(new m.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 10, clientY: 10 }))
    await m.nextTick()
    await m.trigger(m.document.querySelector('.msg-menu-item[data-key="mention"]'), 'click')
    await m.trigger([...m.document.querySelectorAll('.msg-menu-member')].find(b => b.textContent.includes(label) && b.textContent.includes('（') === label.includes('（')), 'click')
  }
  await pick('小助手（書房電腦）')
  assert.equal(vm.draft, '@小助手（書房電腦） ')
  await pick('小助手')
  assert.equal(vm.draft, '@小助手 @小助手（書房電腦） ')
})
