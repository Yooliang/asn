import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { cases } from '../partner-menu-cases.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { PHONE_WHY } = await import('../../ui/lib/chat/actionbar.mjs')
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

const sent = []
const BAR = Object.freeze({
  authStatus: async () => ({ signed_in: true }),
  launchers: async () => ({ machines: [{ node: 'M1', online: true, launcher: { profiles: [] } }] }),
  partnerOp: async req => { sent.push(req); return { ok: true } },
  partnerOps: async () => ({ ops: [] }),
  partnerArchive: async () => ({ ok: true }),
  partnerUsageSince: async () => ({}),
  agentModels: async () => ({ models: null }),
})
const REMOTE = Object.freeze({ available: async () => true, start: async () => ({ id: 'rv', expires_s: 999 }), stop: async () => {} })
const PARTNER = Object.freeze({ id: 'M1/p1', node: 'M1', partnerId: 'p1', agent: 'a', nick: '阿藍', engine: 'claude', status: 'idle' })

async function mountPhonePane(friend) {
  const props = wideProps(true)
  const m = mountComponent(ChatPane, V => V.reactive({ friend, log: [], selfNode: 'PHONE', remoteViewApi: REMOTE, viewActive: true, groupMenu: friend.room === true, ...props }), { globals: { emo: s => s } })
  for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
  return m
}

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
        call: CALL, voice: SPEAK, dict, sheetNav, isPhone, caps: isPhone ? capsAndroid : capsDesktop, barApi: isPhone ? BAR : null,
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

test('#3186 寬版手機的功能列：通話、終端、管理都按得到', async () => {
  const m = await mountPhonePane({ ...PARTNER })
  try {
    for (const slot of ['call', 'window']) {
      const button = m.find(`.abtn[data-slot="${slot}"]`)
      assert.ok(button, `功能列要有 ${slot}`)
      assert.equal(button.getAttribute('aria-disabled'), null, `${slot} 不該反灰：${button.getAttribute('title')}`)
    }
    assert.match(m.find('.abtn[data-slot="window"]').textContent, /終端/)
    const manage = m.findByText('管理', '.actionbar button')
    assert.ok(manage, '功能列要有「管理」')
    assert.equal(manage.disabled, false)
  } finally { m.unmount() }
})

test('#3186 手機的通話鈕永遠只有一顆：寬版在功能列，窄版在輸入列', async () => {
  const wide = await mountPhonePane({ ...PARTNER })
  try {
    const buttons = wide.findAll('[aria-label="通話"]')
    assert.equal(buttons.length, 1)
    assert.ok(buttons[0].closest('.actionbar'), '寬版那顆在功能列')
  } finally { wide.unmount() }
  const narrow = mountComponent(ChatPane, V => V.reactive({ friend: { ...PARTNER }, log: [], selfNode: 'PHONE', noBar: true, phone: true, callApi: CALL, viewActive: true }), { globals: { emo: s => s } })
  try {
    for (let i = 0; i < 4; i++) await narrow.nextTick()
    const buttons = narrow.findAll('[aria-label="通話"]')
    assert.equal(buttons.length, 1)
    assert.ok(!buttons[0].closest('.actionbar'), '窄版那顆在輸入列，不在功能列')
  } finally { narrow.unmount() }
})

test('#3186 寬版手機的功能列：子代理、工作項目灰著寫的是手機看不到', async () => {
  const m = await mountPhonePane({ ...PARTNER, psm: '背景工作 1 件' })
  try {
    for (const [slot, why] of [['subs', PHONE_WHY.subs], ['tasks', PHONE_WHY.tasks]]) {
      const button = m.find(`.abtn[data-slot="${slot}"]`)
      assert.equal(button.getAttribute('aria-disabled'), 'true', slot)
      assert.equal(button.getAttribute('title'), why, slot)
    }
  } finally { m.unmount() }
})

test('#3186 寬版手機的功能列：切換模型按得到，按下去開夥伴操作的對話框（手機沒有型號選單的指令）', async () => {
  const m = await mountPhonePane({ ...PARTNER })
  try {
    const button = m.find('.abtn[data-slot="model"]')
    assert.equal(button.getAttribute('aria-disabled'), null, button.getAttribute('title'))
    await m.trigger(button, 'click')
    for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
    const dialog = m.find('[role="dialog"]', m.document.body)
    assert.ok(dialog, '要開對話框')
    assert.equal(m.find('.abtn[data-slot="model"]').getAttribute('aria-expanded'), 'false', '不開型號選單')
    const choice = m.find('[data-model]', dialog)
    assert.ok(choice, '對話框要列得出型號')
    const sentBefore = sent.length
    await m.trigger(choice, 'click')
    for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
    assert.equal(sent.length, sentBefore + 1, '要走手機的夥伴操作指令送出去')
    assert.match(JSON.stringify(sent.at(-1)), new RegExp(choice.getAttribute('data-model')))
  } finally { m.unmount() }
})

test('#3186 寬版手機：離線的夥伴按得到喚醒', async () => {
  const m = await mountPhonePane({ ...PARTNER, status: 'offline' })
  try {
    const button = m.find('.abtn[data-slot="window"]')
    assert.ok(button)
    assert.match(button.textContent, /喚醒/)
    assert.equal(button.getAttribute('aria-disabled'), null, button.getAttribute('title'))
  } finally { m.unmount() }
})

test('#3186 寬版手機：群組標頭列得出離線的成員', async () => {
  const m = await mountPhonePane({ id: 'room:g1', room: true, agent: 'room:g1', nick: '群組', status: 'idle', offline: ['小明'] })
  try {
    assert.ok(m.find('.mbar-offline'), '群組標頭要有離線名單')
  } finally { m.unmount() }
})

test('#3186 名單頁把手機的功能列指令交給寬版窗格，蓋得過電腦那份', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8')
  assert.match(read('list.js'), /useNarrowChat\(\{[^\n]*\bbarApi: phoneBarApi\b/)
  const html = read('list.html')
  const desk = html.indexOf(':agent-api="chatBarApi"')
  assert.ok(desk > 0 && desk < html.indexOf('v-bind="narrow.paneProps"'), '手機那份要排在後面才蓋得過')
})
