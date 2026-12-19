import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { useNarrowChat } = await import('../../ui/pages/list/use-narrow-chat.mjs')
const { reactive, ref, computed } = probe.Vue
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function rig(caps, isPhone) {
  const friend = { id: 'P/claude', nick: 'claude', node: 'P', status: 'idle' }
  const args = {
    ui: reactive({ active: friend.id }), paneOnly: ref('chat'), mergedTabs: ref([friend]), skin: ref('aero'), askBox: ref(null),
    paneOf: () => null, opsCtx: computed(() => ({})), refreshOpsCtx: () => {}, runOp: () => {}, openGroup: () => {}, isPhone,
  }
  if (caps !== undefined) args.caps = caps
  return useNarrowChat(args)
}

test('#5007 窄版對話看能力表：觸控鍵盤 Enter 換行、電腦沿用 Enter 送出', () => {
  assert.equal(rig(capsAndroid, true).paneProps.value.enterSends, false, '手機窄版對話 Enter 要換行')
  assert.equal(rig(capsDesktop, false).paneProps.value.enterSends, undefined, '電腦不帶 enterSends，沿用 chat-pane 預設 Enter 送出')
})

test('#5007 能力表沒傳到就丟錯，不靜默當成沒有觸控鍵盤', () => {
  assert.throws(() => rig(undefined, true), /caps\.touchKeyboard/)
  assert.throws(() => rig({}, true), /caps\.touchKeyboard/)
  assert.throws(() => rig(null, true), /caps\.touchKeyboard/)
})

test('#5007 守門：use-narrow-chat 不再給 caps 預設值，list.js 把 caps 傳進 useNarrowChat', () => {
  const src = read('ui/pages/list/use-narrow-chat.mjs')
  assert.doesNotMatch(src, /caps = null/)
  assert.doesNotMatch(src, /touchKeyboard: caps\?\./)
  assert.match(read('ui/pages/list/list.js'), /useNarrowChat\(\{[^}]*\bcaps, isPhone,/)
})
