import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const settle = async m => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const room = (id, names) => ({ id, room: true, nick: id, engine: 'room', status: 'idle', mentionable: names.map(label => ({ label, kind: 'ai' })) })
const FINANCE = '財務（牧陽）', REPORT = '報表（擁有者）'

const open = async (enterSends = true) => {
  let state
  const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, ...state, friend: state.friend }) } }
  const m = mountComponent(Shell, Vue => { state = Vue.reactive({ friend: room('群甲', [FINANCE, REPORT]) }); return { log: [], active: true, enterSends } })
  await settle(m)
  const box = () => m.find('.composer textarea')
  const type = async text => { box().value = text; box().selectionStart = box().selectionEnd = text.length; await m.trigger(box(), 'input'); await settle(m) }
  return { m, state, box, type }
}

test('#6470 群組打了 @ 選單開著，按「傳送」送出後選單關掉', async () => {
  const { m, box, type } = await open()
  try {
    await type('麻煩 @')
    assert.equal(m.findAll('.mention-menu button').length, 2, '先確認選單真的開著')
    await m.trigger(m.find('form.composer'), 'submit')
    await settle(m)
    assert.equal(box().value, '')
    assertNoEl(m, '.mention-menu', '送出後選單不能停在空的打字框上')
  } finally { m.unmount() }
})

test('#6470 選單開著時換到別的對話：選單關掉，另一邊的打字框沒有被填字', async () => {
  const { m, state, box, type } = await open()
  try {
    await type('@')
    assert.equal(m.findAll('.mention-menu button').length, 2)
    state.friend = room('群乙', ['別人（別台）'])
    await settle(m)
    assertNoEl(m, '.mention-menu', '換對話後不能帶著上一個群組的名單')
    await m.trigger(box(), 'keydown', { key: 'Tab' })
    await settle(m)
    assert.equal(box().value, '')
    await type('@')
    assert.deepEqual(m.findAll('.mention-menu .mention-name').map(e => e.textContent), ['別人（別台）'], '新的對話照樣打得開')
  } finally { m.unmount() }
})

test('#6470 另一邊存著打到一半的字：換過去選單也關掉，存著的字原樣留著', async () => {
  const { m, state, box, type } = await open()
  const [first, second] = [state.friend, room('群乙', ['別人（別台）'])]
  try {
    state.friend = second
    await settle(m)
    await type('等一下回')
    state.friend = first
    await settle(m)
    await type('@')
    assert.equal(m.findAll('.mention-menu button').length, 2)
    state.friend = second
    await settle(m)
    assert.equal(box().value, '等一下回')
    assertNoEl(m, '.mention-menu', '換過去的打字框有字時也要關掉')
  } finally { m.unmount() }
})

test('#6470 選一位的用法不變：Tab 填進名字、選單關掉、沒有送出', async () => {
  const { m, box, type } = await open()
  try {
    await type('@報')
    await m.trigger(box(), 'keydown', { key: 'Tab' })
    await settle(m)
    assert.equal(box().value, `@${REPORT} `)
    assertNoEl(m, '.mention-menu')
  } finally { m.unmount() }
})

test('#6470 選單開著時按 Enter 一律是選人：Enter 設成送出或換行都一樣', async () => {
  for (const enterSends of [true, false]) {
    const { m, box, type } = await open(enterSends)
    try {
      await type(`@${REPORT}`)
      await m.trigger(box(), 'keydown', { key: 'Enter' })
      await settle(m)
      assert.equal(box().value, `@${REPORT} `, `enterSends=${enterSends}`)
    } finally { m.unmount() }
  }
})
