import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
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

const OTHER = { ...CASE.friend, id: 'M9/p9' }
const DICT = { state: {} }

function mountWide(isPhone, { pane = null, dict = null, records = false } = {}) {
  let n = null
  let ui = null
  const m = mountComponent({
    setup() {
      const V = globalThis.Vue
      ui = V.reactive({ active: CASE.friend.id })
      const sheetNav = records ? { nav: V.reactive({ sheet: null }), push: () => false, gate: { busy: () => false, back() {} } } : null
      n = useNarrowChat({
        ui, paneOnly: V.ref(''), mergedTabs: V.ref([CASE.friend, OTHER]), skin: V.ref('aero'), askBox: V.ref(null),
        paneOf: () => pane, opsCtx: V.computed(() => CASE.ctx), refreshOpsCtx: () => {}, runOp: () => {}, openGroup: () => {},
        call: CALL, voice: SPEAK, dict, sheetNav, isPhone,
      })
      return () => V.h('i')
    },
  })
  return { n, ui, m }
}

function wideProps(isPhone, options) {
  const { n, m } = mountWide(isPhone, options)
  const props = { ...n.paneProps.value }
  m.unmount()
  return props
}

test('#3186 寬版手機的窗格帶得到聽寫與訊息選單的返回', () => {
  const p = wideProps(true, { dict: DICT, records: true })
  assert.ok(p.dictApi?.holdBack)
  assert.ok(p.menuHold)
})

test('#3186 寬版手機按用量條開得出用量抽屜，換分頁就收掉', async () => {
  let resets = 0
  const usageV = { title: '用量' }
  const { n, ui, m } = mountWide(true, { pane: { usageV, usageSinceReset: () => { resets++ } }, records: true })
  try {
    n.openUsage()
    assert.equal(n.usageOpen.value, true)
    assert.equal(n.usageView.value, usageV)
    n.closeUsage()
    assert.equal(n.usageOpen.value, false)
    assert.equal(resets, 1)
    n.openUsage()
    ui.active = OTHER.id
    await m.nextTick()
    assert.equal(n.usageOpen.value, false)
  } finally { m.unmount() }
})

test('#3186 寬版電腦的用量不走手機抽屜', () => {
  const { n, m } = mountWide(false, { pane: { usageV: { title: '用量' } } })
  try {
    n.openUsage()
    assert.equal(n.usageOpen.value, false)
  } finally { m.unmount() }
})

test('#3186 用量抽屜不綁在窄版的聊天頭部底下', () => {
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  const from = html.indexOf('<template v-if="narrow.friend">')
  const end = html.indexOf('</template>', from)
  const drawer = html.indexOf('<div class="m-ops" v-if="narrow.usageOpen && narrow.usageView"')
  assert.ok(from > 0 && drawer > end, '抽屜要在窄版那一段外面')
})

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
