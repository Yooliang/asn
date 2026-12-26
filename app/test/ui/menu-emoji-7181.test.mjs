import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: 'a', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const EMO = '.toolbar button[aria-label="表情符號"]'

async function withPicker(run) {
  const m = mountComponent(ChatPane, { friend, msgs: [], active: true })
  const doc = m.find('.compose-main').ownerDocument, win = doc.defaultView
  const press = el => el.dispatchEvent(new win.Event('pointerdown', { bubbles: true, cancelable: true }))
  const key = (el, k, o = {}) => { const e = new win.Event('keydown', { bubbles: true, cancelable: true }); Object.assign(e, { key: k, ...o }); el.dispatchEvent(e); return e }
  const outside = doc.createElement('button')
  doc.body.append(outside)
  try {
    await settle(m)
    m.find(EMO).click()
    await settle(m)
    assert.ok(m.find('.picker'), '按表情鈕要打開')
    await run({ m, press, key, outside, shown: async () => { await settle(m); return m.findAll('.picker').length > 0 } })
  } finally { outside.remove(); m.unmount() }
}

test('#7181 表情選單：按輸入區以外的地方就收，在輸入區裡按不收', async () => {
  await withPicker(async ({ m, press, outside, shown }) => {
    press(m.find('textarea'))
    assert.equal(await shown(), true, '按輸入框不收')
    press(m.find('.picker button'))
    assert.equal(await shown(), true, '按選單自己不收')
    press(outside)
    assert.equal(await shown(), false, '按別處要收')
    m.find(EMO).click()
    assert.equal(await shown(), true, '收掉後還能再打開')
    press(m.find('.messages, .msgs, .chat-log') ?? outside)
    assert.equal(await shown(), false, '按訊息區要收')
  })
})

test('#7181 表情選單：按 Esc 收起來，不再往外傳；選字中的 Esc 不算', async () => {
  await withPicker(async ({ m, key, shown }) => {
    let leaked = 0
    const win = m.find('.picker').ownerDocument.defaultView
    const spy = () => { leaked++ }
    win.addEventListener('keydown', spy)
    try {
      key(m.find('textarea'), 'Escape', { isComposing: true })
      assert.equal(await shown(), true, '輸入法選字中不收')
      key(m.find('textarea'), 'a')
      assert.equal(await shown(), true, '按別的鍵不收')
      leaked = 0
      const e = key(m.find('textarea'), 'Escape')
      assert.equal(await shown(), false, 'Esc 要收')
      assert.deepEqual([e.defaultPrevented, leaked], [true, 0], '這一下 Esc 只收選單')
      key(m.find('textarea'), 'Escape')
      assert.equal(leaked, 1, '選單關著時 Esc 照舊往外傳')
      m.find(EMO).click()
      await shown()
      const b = m.find('.picker button')
      b.focus()
      key(b, 'Escape')
      assert.equal(await shown(), false)
      assert.ok(win.document.activeElement === m.find('textarea'), '停在表情上按 Esc，焦點回輸入框')
    } finally { win.removeEventListener('keydown', spy) }
  })
})

test('#7181 表情選單：選一個表情照舊進輸入框並收起來', async () => {
  await withPicker(async ({ m, shown }) => {
    const b = m.find('.picker button')
    b.click()
    assert.equal(await shown(), false)
    assert.equal(m.find('textarea').value.trim(), b.getAttribute('title'))
  })
})

test('#7181 表情選單跟著「＋」那排工具一起收，下次打開「＋」不會還留著，也不會吃掉一次 Esc', async () => {
  await withPicker(async ({ m, press, key, shown }) => {
    m.find('.mc-plus').click()
    assert.equal(await shown(), true)
    press(m.find('textarea'))
    assert.equal(await shown(), false, '「＋」收起來時表情也收')
    assert.equal(key(m.find('textarea'), 'Escape').defaultPrevented, false, '沒有選單開著，Esc 不攔')
    m.find('.mc-plus').click()
    assert.equal(await shown(), false, '再開「＋」不會自己跳出表情')
  })
})
