import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

let signedIn = true
globalThis.__TAURI__ = {
  core: {
    invoke: async (cmd) => {
      if (cmd === 'auth_status') return { signed_in: signedIn }
      if (cmd === 'autostart_get') return false
      return null
    },
  },
}
const { AsnConfirm } = await import('../../ui/lib/core/ui-kit.mjs')
const { LogoutPanel } = await import('../../ui/lib/account/login-panel.mjs')
const { LOGOUT_CANCEL_LABEL, LOGOUT_ONLY_LABEL, LOGOUT_STOP_LABEL } = await import('../../ui/lib/account/login.mjs')

const spyScroll = (m) => {
  const proto = m.window.HTMLElement.prototype
  const had = Object.getOwnPropertyDescriptor(proto, 'scrollIntoView')
  const calls = []
  proto.scrollIntoView = function (arg) { calls.push({ el: this, arg }) }
  const restore = () => { if (had) Object.defineProperty(proto, 'scrollIntoView', had); else delete proto.scrollIntoView }
  return { calls, restore }
}

test('#8024 共用確認框一出現就捲到整塊看得見（nearest：本來看得見的由瀏覽器保持不動）', async () => {
  const Host = {
    components: { AsnConfirm },
    setup() { const show = globalThis.Vue.ref(false); return { show } },
    template: `<div><button class="open" @click="show = true">移除</button><asn-confirm v-if="show" danger text="要移除這台設備嗎？" yes="移除" no="取消" @no="show = false"></asn-confirm></div>`,
  }
  const m = mountComponent(Host)
  const spy = spyScroll(m)
  try {
    await m.nextTick()
    assert.equal(spy.calls.length, 0, '還沒出現確認框就不捲')
    await m.trigger(m.find('.open'), 'click')
    await m.nextTick()
    const box = m.find('.asn-confirm')
    assert.ok(box, '確認框出現')
    assert.equal(spy.calls.length, 1, '出現時捲一次')
    assert.equal(spy.calls[0].el, box, '捲的是確認框整塊')
    assert.deepEqual(spy.calls[0].arg, { block: 'nearest' }, '用 nearest：看得見就不動，看不見才捲到剛好露出')
  } finally { spy.restore(); m.unmount() }
})

test('#8024 設定「個人」按「登出」：兩行說明＋三顆鈕那一塊出現時捲進畫面', async () => {
  signedIn = true
  const m = mountComponent(LogoutPanel)
  const spy = spyScroll(m)
  try {
    const btn = await waitFor(() => m.findAll('.logout-set button').find((b) => b.textContent.trim() === '登出'), { what: '登出鈕出現' })
    assert.equal(spy.calls.length, 0, '按之前不捲')
    await m.trigger(btn, 'click')
    const ask = m.find('[role=alertdialog][aria-label="確認登出"]')
    assert.ok(ask, '出現確認登出框')
    assert.deepEqual(m.findAll('button', ask).map((b) => b.textContent.trim()), [LOGOUT_CANCEL_LABEL, LOGOUT_ONLY_LABEL, LOGOUT_STOP_LABEL])
    await waitFor(() => spy.calls.length > 0, { what: '確認區捲進畫面' })
    assert.equal(spy.calls.length, 1, '只捲一次')
    assert.equal(spy.calls[0].el, ask, '捲的是整塊確認區，三顆鈕都在裡面')
    assert.deepEqual(spy.calls[0].arg, { block: 'nearest' })
    await m.trigger(m.findByText(LOGOUT_CANCEL_LABEL, 'button', ask), 'click')
    await m.nextTick()
    assert.equal(spy.calls.length, 1, '取消收起時不再捲')
  } finally { spy.restore(); m.unmount() }
})

test('#8024 手機的登出確認（共用確認框）出現時也捲進畫面', async () => {
  signedIn = true
  const m = mountComponent(LogoutPanel, { autostart: false })
  const spy = spyScroll(m)
  try {
    const btn = await waitFor(() => m.findAll('.logout-set button').find((b) => b.textContent.trim() === '登出'), { what: '登出鈕出現' })
    await m.trigger(btn, 'click')
    const box = await waitFor(() => m.find('.asn-confirm'), { what: '手機確認框出現' })
    await waitFor(() => spy.calls.length > 0, { what: '確認框捲進畫面' })
    assert.equal(spy.calls.length, 1)
    assert.equal(spy.calls[0].el, box)
    assert.deepEqual(spy.calls[0].arg, { block: 'nearest' })
  } finally { spy.restore(); m.unmount() }
})
