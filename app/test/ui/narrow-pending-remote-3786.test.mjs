import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { NARROW_CHAT_PANE_PROPS } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { TERM_KEYS } from '../../ui/lib/term/term-keys.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const tick = async m => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
const remote = { ...pendingFriend({ node: 'n2', device: '大機', name: '小乙', profileId: 'claude', mode: 'window', launchDisplay: 'foreground', t0: 1 }), stuck: 'trust', gaveUp: false, firstNotSent: false }
const hub = { on: () => () => {}, off() {}, emit() {}, ready: async () => {}, subscribe: () => () => {} }
const apis = () => ({ remoteViewApi: { available: async () => true, start: async () => ({ id: 'v1', expires_s: 600 }), pause: async () => {}, stop: async () => {} }, remoteInputApi: { start: async () => ({ id: 'i1', expires_s: 120 }), send: async () => {}, pause: async () => {}, stop: async () => {} } })

async function mountNarrow(narrow) {
  const m = mountComponent(ChatPane, V => V.reactive({ friend: remote, log: [], active: true, selfNode: 'n1', eventHub: hub, termViewApi: { pane: async () => null, notices: async () => [] }, ...apis(), ...(narrow ? NARROW_CHAT_PANE_PROPS : {}) }), { globals: { emo: s => s } })
  await tick(m)
  return m
}

test('窄版：點進開在別台的開啟中那一列，右邊有「終端」；開了看畫面就有按鍵列，電腦寬版沒有', async () => {
  for (const narrow of [true, false]) {
    const m = await mountNarrow(narrow)
    try {
      const btn = m.findByText('終端')
      assert.ok(btn && !btn.disabled, `終端鈕要在而且能按（${narrow ? '窄版' : '寬版'}）`)
      assert.ok(m.container.textContent.includes('等你回答：信任資料夾'))
      assertNoEl(m, '.m-term-keys', '還沒開看畫面不放按鍵列')
      await m.trigger(btn, 'click')
      await tick(m)
      assert.ok(m.findByText('打字'), '看畫面時有打字鈕')
      if (narrow) {
        const keys = m.findAll('.m-term-keys .m-term-key')
        assert.deepEqual(keys.map(k => k.textContent.trim()), TERM_KEYS.map(k => k.label), '窄版的按鍵列：上、下、Esc、Enter，由使用者自己點')
      } else assertNoEl(m, '.m-term-keys', '寬版靠打字視窗，不放按鍵列')
    } finally { m.unmount() }
  }
})

test('窄版的按鍵列只在使用者點了才送，沒有任何程式代按', () => {
  const src = fs.readFileSync(new URL('../../ui/lib/term/open-wait-pane.mjs', import.meta.url), 'utf8')
  assert.match(src, /@click="press\(k\)"/)
  assert.doesNotMatch(src.replace(/const press = k => \{[\s\S]*?\n    \}/, ''), /sendKey\(/)
})
