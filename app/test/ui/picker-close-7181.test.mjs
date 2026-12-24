import test from 'node:test'
import assert from 'node:assert/strict'
import { backend, mountPane, settle } from '../helpers/saved-loc-pane.mjs'

const emojiButton = m => m.find('.toolbar .tool.icon[aria-label="表情符號"]')
const picker = m => m.find('.toolbar .picker')
const isOpen = m => Boolean(picker(m))
const press = async (m, el) => { await m.trigger(el, 'pointerdown', { bubbles: true }); await settle(m) }
const click = async (m, el) => { await press(m, el); await m.trigger(el, 'click', { bubbles: true }); await settle(m) }
const esc = async m => { m.window.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Escape' })); await settle(m) }

async function opened(run) {
  const m = await mountPane(backend(), [])
  try {
    await click(m, emojiButton(m))
    assert.ok(isOpen(m), '按表情要先打得開')
    await run(m)
  } finally { m.unmount() }
}

test('#7181 表情選單：按輸入區以外的地方（訊息、別的按鈕）就收', () => opened(async m => {
  const other = m.document.createElement('button')
  m.document.body.appendChild(other)
  await press(m, other)
  assert.equal(isOpen(m), false, '按別處要收')
  await click(m, emojiButton(m))
  await press(m, m.find('.msgs'))
  assert.equal(isOpen(m), false, '按訊息區要收')
  other.remove()
}))

test('#7181 表情選單：按 Esc 會收，其他鍵不會', () => opened(async m => {
  m.window.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'a' }))
  await settle(m)
  assert.ok(isOpen(m))
  await esc(m)
  assert.equal(isOpen(m), false)
}))

test('#7181 表情選單：在輸入區裡按不收；選一個表情會進輸入框；再按一次表情也會收', () => opened(async m => {
  await press(m, m.find('.composer textarea'))
  assert.ok(isOpen(m), '在輸入框裡按不收')
  const one = picker(m).querySelector('button'), code = one.title
  await click(m, one)
  assert.ok(m.find('.composer textarea').value.includes(code), `輸入框要有 ${code}`)
  assert.equal(isOpen(m), false, '選好就收')
  await click(m, emojiButton(m))
  assert.ok(isOpen(m))
  await click(m, emojiButton(m))
  assert.equal(isOpen(m), false)
}))
