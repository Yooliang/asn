import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { cases } from '../partner-menu-cases.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { useNarrowChat } = await import('../../ui/pages/list/use-narrow-chat.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const CASE = cases().find(c => c.friend.status === 'idle' && c.ctx.signedIn === true)
const CALL = { phaseText: {}, keepAwake() {}, holdBack: () => () => {}, newCall: () => ({ state: { active: false }, start: async () => true, end: async () => {} }) }
const SPEAK = { state: { tts: { key: '', phase: 'idle' } }, speak() {}, stop() {} }

function wideProps(isPhone) {
  let n = null
  const m = mountComponent({
    setup() {
      const V = globalThis.Vue
      n = useNarrowChat({
        ui: V.reactive({ active: CASE.friend.id }), paneOnly: V.ref(''), mergedTabs: V.ref([CASE.friend]), skin: V.ref('aero'), askBox: V.ref(null),
        paneOf: () => null, opsCtx: V.computed(() => CASE.ctx), refreshOpsCtx: () => {}, runOp: () => {}, openGroup: () => {},
        call: CALL, voice: SPEAK, dict: null, isPhone,
      })
      return () => V.h('i')
    },
  })
  const props = { ...n.paneProps.value }
  m.unmount()
  return props
}

test('#3186 寬版手機：窗格拿到通話與朗讀、不帶電腦的麥克風與截圖、Enter 換行；工具列與外觀照電腦版', () => {
  const p = wideProps(true)
  assert.equal(p.callApi, CALL)
  assert.equal(p.speakApi, SPEAK)
  assert.deepEqual([p.phone, p.camera, p.enterSends, p.active, p.voice, p.shotApi], [true, true, false, false, null, null])
  for (const key of ['noBar', 'winMode', 'dpMode', 'bubble', 'toolbar', 'showBack', 'hideBusyWarn']) assert.equal(key in p, false, `${key} 不帶：寬版照電腦版`)
})

test('#3186 寬版電腦：什麼都不帶', () => {
  assert.deepEqual(wideProps(false), {})
})

test('#3186 寬版手機的聊天窗格有通話鈕', async () => {
  const props = wideProps(true)
  const m = mountComponent(ChatPane, V => V.reactive({ friend: { id: 'M1/p1', node: 'M1', agent: 'a', nick: '阿藍', engine: 'claude', status: 'idle' }, log: [], ...props }), { globals: { emo: s => s } })
  try {
    for (let i = 0; i < 4; i++) await m.nextTick()
    const button = m.find('[aria-label="通話"]')
    assert.ok(button, '寬版手機要有通話鈕')
  } finally { m.unmount() }
})
