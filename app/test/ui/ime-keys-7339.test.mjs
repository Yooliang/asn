import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { guardImeKeys } from '../../ui/lib/core/ime-keys.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')
warm.unmount()

const picking = { Chrome: { isComposing: true, keyCode: 229 }, Safari: { isComposing: false, keyCode: 229 } }
const typed = { isComposing: false, keyCode: 13 }

function press(el, key, marks) {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  for (const [k, value] of Object.entries(marks)) Object.defineProperty(e, k, { value })
  el.dispatchEvent(e)
  return e
}

const done = new WeakSet()
const guardOnce = () => { if (!done.has(window)) { done.add(window); guardImeKeys(window) } }

test('#7339 打字框：選字中的 Enter 不送出、字留著，選完再按才送出', async () => {
  const friend = { id: 'M1/p1', node: 'M1', agent: 'a1', nick: '夥伴', engine: 'claude', status: 'idle', partnerId: 'p_' + '1'.repeat(20) }
  const m = mountComponent(ChatPane, { friend, log: [], active: true })
  try {
    guardOnce()
    const box = m.find('.composer textarea')
    await m.trigger(box, 'input', { value: '你好嗎' })
    for (const [name, marks] of Object.entries(picking)) {
      const e = press(box, 'Enter', marks)
      await m.nextTick()
      assert.equal(e.defaultPrevented, false, `${name}：輸入法的確定不能被擋掉`)
      assert.equal(m.emitted('send').length, 0, name)
      assert.equal(box.value, '你好嗎', name)
    }
    press(box, 'Enter', typed)
    await m.nextTick()
    assert.equal(m.emitted('send').length, 1)
  } finally { m.unmount() }
})

test('#7339 建群組的名稱：選字中的 Enter 不建立', async () => {
  let made = 0
  const m = mountComponent(GroupSheet, { flow: { state: { view: 'create', name: '財務小組', choices: [], picks: [], busy: false, note: '', error: '' }, close() {}, createProblem: () => '', submitCreate: () => { made++ } } })
  try {
    guardOnce()
    await m.nextTick()
    const box = m.find('.gs-input', m.document.body)
    for (const marks of Object.values(picking)) press(box, 'Enter', marks)
    assert.equal(made, 0)
    press(box, 'Enter', typed)
    assert.equal(made, 1)
  } finally { m.unmount() }
})

test('#7339 選字中的 Esc 不關東西；終端畫面照收按鍵', () => {
  const m = mountComponent({ template: '<div><input class="a"><div class="xterm"><textarea class="t"></textarea></div></div>' })
  try {
    guardOnce()
    const got = []
    const listen = e => got.push(`${e.target.className}:${e.key}`)
    window.addEventListener('keydown', listen, true)
    press(m.find('.a'), 'Escape', picking.Chrome)
    press(m.find('.t'), 'Enter', picking.Safari)
    press(m.find('.a'), 'Escape', typed)
    window.removeEventListener('keydown', listen, true)
    assert.deepEqual(got, ['t:Enter', 'a:Escape'])
  } finally { m.unmount() }
})

test('#7339 會打字的視窗，進入點都接上', () => {
  for (const f of ['list', 'chat', 'panel', 'onboard']) assert.match(fs.readFileSync(new URL(`../../ui/pages/${f}/${f}.js`, import.meta.url), 'utf8'), /\nguardImeKeys\(window\)/, f)
})
