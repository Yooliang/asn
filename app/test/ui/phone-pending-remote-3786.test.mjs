import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { narrowChatPaneProps, widePhoneChatPaneProps } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { pendingFriend } from '../../ui/lib/partner/partner.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
globalThis.Terminal = class { attachCustomWheelEventHandler() {} loadAddon() {} open() {} onData() {} onScroll() {} write() {} resize() {} refresh() {} dispose() {} }
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
after(() => {
  probe.unmount()
  delete globalThis.Terminal
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const tick = async m => { for (let i = 0; i < 8; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
const friend = { ...pendingFriend({ node: 'n2', device: '大機', name: '小乙', profileId: 'claude', mode: 'window', t0: 1 }), stuck: 'trust', gaveUp: false, firstNotSent: false }

async function open(props) {
  const calls = { start: 0, stop: 0 }
  const remoteViewApi = { available: async () => true, start: async () => { calls.start += 1; return { id: 'v1', expires_s: 600 } }, pause: async () => {}, stop: async () => { calls.stop += 1 }, granted: async () => false, revoke: async () => {} }
  let state = null
  const m = mountComponent(ChatPane, V => {
    state = V.reactive({ friend, log: [], selfNode: 'n1', eventHub: { readyFor: async () => {}, subscribe: () => () => {} }, termViewApi: { pane: async () => null, notices: async () => [] }, remoteViewApi, active: true, ...props })
    return state
  }, { globals: { emo: s => s } })
  await tick(m)
  return { m, calls, state: () => state }
}

const PHONES = [['窄版手機', narrowChatPaneProps({ isPhone: true })], ['寬版手機', widePhoneChatPaneProps()]]

for (const [label, paneProps] of PHONES) {
  test(`#3786 ${label}：開啟中那一頁按得到「終端」、看得到那台的畫面，離開對話就結束觀看`, async () => {
    assert.equal(paneProps.active, false, '手機的屬性本來就把 active 蓋成 false')
    const t = await open({ ...paneProps, viewActive: true })
    try {
      const btn = t.m.findByText('終端')
      assert.ok(btn && !btn.disabled, '終端鈕要能按')
      await t.m.trigger(btn, 'click')
      await tick(t.m)
      assert.equal(t.calls.start, 1, '要真的向那台發起看畫面')
      t.state().viewActive = false
      await tick(t.m)
      assert.equal(t.calls.stop, 1, '離開對話要結束觀看')
      assertNoEl(t.m, '.tp-body')
    } finally { t.m.unmount() }
  })
}

test('#3786 電腦版：開啟中那一頁切到別的分頁，觀看照舊不中斷', async () => {
  const t = await open({})
  try {
    await t.m.trigger(t.m.findByText('終端'), 'click')
    await tick(t.m)
    assert.equal(t.calls.start, 1)
    t.state().active = false
    await tick(t.m)
    assert.equal(t.calls.stop, 0)
    assert.ok(t.m.find('.tp-body'))
  } finally { t.m.unmount() }
})
