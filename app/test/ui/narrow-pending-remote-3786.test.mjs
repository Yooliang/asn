import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { NARROW_CHAT_PANE_PROPS } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { TERM_KEYS, findNumberedOptions } from '../../ui/lib/term/term-keys.mjs'

const SCREEN = fs.readFileSync(new URL('../../src-tauri/tests/fixtures/term-screens/claude-permission-bash.txt', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { RemoteOpen } = await import('../../ui/lib/term/open-wait-pane.mjs')
const Frame = { props: ['name'], emits: ['screen'], setup: (_, { emit }) => { probe.Vue.onMounted(() => emit('screen', { text: SCREEN, cols: 80 })); return () => probe.Vue.h('i', { class: 'frame-stub' }) } }
RemoteOpen.components = { RemoteView: Frame, RemoteInput: Frame }
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const tick = async m => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
const remote = { ...pendingFriend({ node: 'n2', device: '大機', name: '小乙', profileId: 'claude', mode: 'window', launchDisplay: 'foreground', t0: 1 }), stuck: 'trust', gaveUp: false, firstNotSent: false }
const hub = { readyFor: async () => {}, subscribe: () => () => {} }
const apis = () => ({ remoteViewApi: { available: async () => true, start: async () => ({ id: 'v1', expires_s: 600 }), pause: async () => {}, stop: async () => {} }, remoteInputApi: { start: async () => ({ id: 'i1', expires_s: 120 }), send: async () => {}, pause: async () => {}, stop: async () => {} } })

async function mountNarrow(narrow) {
  const m = mountComponent(ChatPane, V => V.reactive({ friend: remote, log: [], active: true, selfNode: 'n1', eventHub: hub, termViewApi: { pane: async () => null, notices: async () => [] }, ...apis(), ...(narrow ? NARROW_CHAT_PANE_PROPS : {}) }), { globals: { emo: s => s } })
  await tick(m)
  return m
}

test('窄版：點進開在別台的開啟中那一列，右邊有「終端」；開了看畫面就有現成的按鍵區（含數字鈕），電腦寬版沒有', async () => {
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
      await tick(m)
      const nums = findNumberedOptions(SCREEN)
      assert.ok(nums.length >= 2, '真畫面本身要有編號選項')
      if (narrow) {
        const keys = m.findAll('.m-term-keys .m-term-key')
        assert.deepEqual(keys.slice(0, TERM_KEYS.length).map(k => k.textContent.trim()), TERM_KEYS.map(k => k.label), '窄版接現成的按鍵區（#2738）：上、下、Esc、Enter')
        assert.ok(m.findAll('.m-term-keys .m-term-sub').some(k => /^\d/.test(k.textContent.trim())), '畫面上有編號選項就多出數字鈕')
        assert.ok(m.find('.m-term-copy'), '有複製畫面文字')
      } else assertNoEl(m, '.m-term-keys', '寬版維持原樣：不放按鍵區')
    } finally { m.unmount() }
  }
})

test('按鍵區只接現成的一套：新程式沒有另寫按鍵列，也沒有程式代按', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  const pane = read('lib/term/open-wait-pane.mjs')
  assert.doesNotMatch(pane, /TERM_KEYS|m-term-keys|numberKeys|findNumberedOptions/)
  assert.match(read('lib/chat/chatpane/template.mjs'), /<template #keys="k"><term-key-area v-if="noBar" :number-key-list="numberKeyList"[^>]*@press="k\.press"/)
  assert.equal((read('lib/chat/chatpane/template.mjs').match(/m-term-keys/g) ?? []).length, 0)
  assert.equal((read('lib/term/term-key-area.mjs').match(/m-term-keys/g) ?? []).length, 1)
  assert.doesNotMatch(pane.replace(/const press = k => \{[\s\S]*?\n    \}/, ''), /sendKey\(/)
})
