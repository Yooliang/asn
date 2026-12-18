import { test, after, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { cases } from '../partner-menu-cases.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { useNarrowChat, SHAKE_MS } = await import('../../ui/pages/list/use-narrow-chat.mjs')
const { reactive, ref, computed } = probe.Vue
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const c = new Map(cases().map(x => [x.name, x])).get('claude|idle|P|ok')
const rig = isPhone => {
  const ui = reactive({ active: c.friend.id })
  return useNarrowChat({
    ui, paneOnly: ref('chat'), mergedTabs: ref([c.friend]), skin: ref('aero'), askBox: ref(null), paneOf: () => null,
    opsCtx: computed(() => c.ctx), refreshOpsCtx: () => {}, runOp: () => {}, openGroup: () => {}, voice: { state: { mic: { phase: 'idle' }, tts: { error: '' } }, speak() {} },
    isPhone, caps: isPhone ? capsAndroid : capsDesktop,
  })
}

test('#3186 n5 收到對方的震動：手機窄版正在看的那位，對話畫面抖一下（0.7 秒後停）', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const n = rig(true)
    assert.ok(!n.stackClass.value.shake)
    n.shakeFor(c.friend.id)
    assert.equal(n.stackClass.value.shake, true)
    mock.timers.tick(SHAKE_MS - 1)
    assert.equal(n.stackClass.value.shake, true)
    mock.timers.tick(1)
    assert.ok(!n.stackClass.value.shake)
    n.shakeFor(c.friend.id)
    mock.timers.tick(500)
    n.shakeFor(c.friend.id)
    mock.timers.tick(500)
    assert.equal(n.stackClass.value.shake, true, '連續兩次：從第二次重新算 0.7 秒')
    mock.timers.tick(200)
    assert.ok(!n.stackClass.value.shake)
  } finally { mock.timers.reset() }
})

test('#3186 n5 不是正在看的那位、或不是手機（電腦用視窗自己的抖法）：不抖', () => {
  const phone = rig(true)
  phone.shakeFor('P/別人')
  assert.ok(!phone.stackClass.value.shake)
  const desk = rig(false)
  desk.shakeFor(c.friend.id)
  assert.ok(!desk.stackClass.value.shake)
  assert.ok(SHAKE_MS === 700)
})

test('#3186 n5 接線：清單頁收到通知有震動就叫窄版抖；樣式用手機頁同一份的 .m-chat.shake', () => {
  assert.match(read('pages/list/list.js'), /core\.on\('notify', n => \{ if \(n\.shake\) narrow\.shakeFor\(n\.friend\.id\) \}\)/)
  assert.match(read('themes/base/mobile.css'), /\.m-chat\.shake\{animation:m-shake \.7s\}/)
  assert.match(read('pages/list/chat-open.mjs'), /if \(n\.shake\) void windowApi\.shake\(/, '電腦的抖視窗照舊')
})
