import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { cases } from '../partner-menu-cases.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { NARROW_CHAT_PANE_PROPS } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { USAGE_TEXT } from '../../ui/lib/usage/usage-model.mjs'
import { NOT_PAIRED_YET_DESKTOP_TEXT, NOT_PAIRED_YET_TEXT } from '../../ui/lib/partner/partner-ops.mjs'
import { closeChatTab, openChatTab } from '../../ui/lib/roster/ctabs.mjs'
import { panelTabId } from '../../ui/lib/settings/panels.mjs'
import { normalizeCatKey } from '../../ui/lib/settings/settings-cats.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { useNarrowChat, NARROW_LIST_PANE_PROPS } = await import('../../ui/pages/list/use-narrow-chat.mjs')
const { setNarrowPhoneCss, NARROW_PHONE_CSS_ID, NARROW_PHONE_PAGE_CSS_ID } = await import('../../ui/lib/settings/phone-css.mjs')
const { useWideDevice } = await import('../../ui/pages/list/use-wide-device.mjs')
const { reactive, ref, computed, nextTick } = probe.Vue
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const BY_CASE = new Map(cases().map(c => [c.name, c]))
const pick = name => { const c = BY_CASE.get(name); assert.ok(c, `對照表少了 ${name}`); return c }

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const Pane = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, this.$attrs) } }

function rig({ caseName = 'claude|idle|P|ok', column = 'chat', skin = 'aero', pane = {}, askLine = '', isPhone, deviceCss } = {}) {
  const c = pick(caseName)
  const other = { id: 'P/other', nick: 'other', node: 'P', status: 'idle', partnerId: 'p_00000000000000000099' }
  const ui = reactive({ active: c.friend.id })
  const paneOnly = ref(column)
  const mergedTabs = ref([c.friend, other])
  const skinRef = ref(skin)
  const askBox = ref(askLine ? { headLine: askLine } : null)
  const paneState = reactive({ ...pane })
  const calls = { runOp: [], openGroup: [], refresh: 0, jump: [], since: 0, recalc: 0, sinceReset: 0 }
  Object.assign(paneState, {
    jumpMember: key => calls.jump.push(key), usageSince: () => { calls.since++ }, usageRecalc: () => { calls.recalc++ }, usageSinceReset: () => { calls.sinceReset++ },
  })
  const voice = { state: { mic: { phase: 'idle' }, tts: { error: '' } }, speak() {} }
  const api = useNarrowChat({
    ui, paneOnly, mergedTabs, skin: skinRef, askBox, paneOf: id => (id === c.friend.id ? paneState : null),
    opsCtx: computed(() => c.ctx), refreshOpsCtx: () => { calls.refresh++ }, runOp: (f, key) => calls.runOp.push([f.id, key]), openGroup: (id, key) => calls.openGroup.push([id, key]), voice,
    ...(isPhone === undefined ? {} : { isPhone, caps: isPhone ? capsAndroid : capsDesktop }),
    ...(deviceCss ? { deviceCss } : {}),
  })
  return { api, ui, paneOnly, mergedTabs, paneState, calls, friend: c.friend, other, voice, askBox }
}

test('哪一頁算窄版對話頁：單窗格顯示對話、而且目前分頁是好友或群組的對話才有；顯示名單、並排、面板分頁都沒有', () => {
  const r = rig()
  assert.equal(r.api.on.value, true)
  assert.equal(r.api.friend.value.id, r.friend.id)
  r.paneOnly.value = 'list'
  assert.equal(r.api.on.value, false, '名單在前時，對話區是藏起來的，不掛手機標題列')
  r.paneOnly.value = ''
  assert.equal(r.api.on.value, false, '並排（寬）時完全不動')
  r.paneOnly.value = 'chat'
  r.ui.active = 'S:term'
  assert.equal(r.api.on.value, false, '目前是終端／指引／設定／通知這類面板分頁：保持原本的畫面，不掛手機標題列')
})

test('對話區的類別和手機的對話頁同一套：窄版掛 m-chat，群組多一個 is-room（群組標題列離線鈕的排法靠它）；窄版停在名單時先掛好（滑過去不換樣子）；寬版不掛', () => {
  const room = rig({ caseName: 'room|idle|P|ok' })
  assert.deepEqual(room.api.stackClass.value, { 'm-chat': true, 'is-room': true })
  assert.deepEqual(rig().api.stackClass.value, { 'm-chat': true, 'is-room': false })
  room.paneOnly.value = ''
  assert.equal(room.api.stackClass.value, null)
  room.paneOnly.value = 'list'
  assert.deepEqual(room.api.stackClass.value, { 'm-chat': true, 'is-room': true })
})

test('對話窗格參數：窄版（顯示名單或對話）一律是手機長相，寬版是空的；不蓋掉電腦自己的 active，麥克風與截圖拿掉、念出訊息留著', () => {
  const r = rig()
  const props = r.api.paneProps.value
  for (const k of Object.keys(NARROW_CHAT_PANE_PROPS)) assert.equal(props[k], NARROW_CHAT_PANE_PROPS[k], `${k} 取手機的值`)
  assert.equal('active' in props, false, 'active 是電腦自己的（切回分頁要捲到底、聚焦輸入框），不能被手機的 false 蓋掉')
  assert.equal('enterSends' in props, false, '電腦有實體鍵盤：Enter 照電腦送出，不被手機的換行蓋掉')
  assert.equal(props.showBack, false, '窗格自己的返回列不出現')
  assert.equal(props.voice, null, '窄版沒有麥克風')
  assert.equal(props.shotApi, null, '窄版沒有截圖')
  assert.equal(props.speakApi, r.voice, '念出訊息的喇叭鈕仍然有（走 speakApi，同手機）')
  assert.equal(props.noBar, true); assert.equal(props.camera, true); assert.equal(props.phone, true)
  r.paneOnly.value = 'list'
  assert.equal(r.api.paneProps.value, props, '窄版顯示名單時窗格也是手機長相，切換分頁時不來回換參數')
  r.paneOnly.value = ''
  assert.deepEqual({ ...r.api.paneProps.value }, {}, '寬版不帶任何參數')
  assert.deepEqual(Object.keys(NARROW_LIST_PANE_PROPS).sort(), ['shotApi', 'showBack', 'voice'])
})

test('Enter 換行跟著觸控鍵盤、自動聚焦跟著是不是手機，都不跟寬度：手機 Enter 換行、不聚焦（階段 5 換成窄版根畫面時），電腦窄版 Enter 送出、自動聚焦', async () => {
  const run = async isPhone => {
    const sends = []
    const r = rig({ isPhone })
    const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: 'asn阿藍', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
    const m = mountComponent(Pane, V => V.reactive({ friend, log: [], active: true, ...r.api.paneProps.value, onSend: text => sends.push(text) }), { globals: { emo: s => s } })
    try {
      for (let i = 0; i < 4; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() }
      const box = m.find('textarea')
      const focused = document.activeElement === box
      await m.trigger(box, 'input', { value: '改完推上來' })
      await m.trigger(box, 'keydown', { key: 'Enter' })
      return { focused, sends }
    } finally { m.unmount() }
  }
  const phone = await run(true)
  assert.equal(phone.focused, false, '手機不自動聚焦（軟鍵盤會彈出來）')
  assert.deepEqual(phone.sends, [], '手機 Enter 是換行')
  const desk = await run(false)
  assert.equal(desk.focused, true, '電腦窄版切到對話自動聚焦')
  assert.deepEqual(desk.sends, ['改完推上來'], '電腦窄版 Enter 送出')
})

test('剛開不久那句跟著「是不是手機」、不跟寬度：電腦窄版寫電腦版那句，手機才寫從手機操作那句', () => {
  const why = isPhone => {
    const v = rig({ caseName: 'pendingNoCode|idle|P|ok', isPhone }).api.ops.value
    return [...v.notes, ...v.rows.map(r => r.reason)].join('\n')
  }
  const desk = why(false)
  assert.ok(desk.includes(NOT_PAIRED_YET_DESKTOP_TEXT), desk)
  assert.doesNotMatch(desk, /手機/)
  assert.ok(why(true).includes(NOT_PAIRED_YET_TEXT), why(true))
})

test('標題列：名字、狀態行、⋯；選項框正在等人選時狀態行換成它的那一句；有管理項目才有 ⋯', () => {
  const r = rig({ askLine: '等你選' })
  const h = r.api.head.value
  assert.equal(h.status.kind, 'ask'); assert.equal(h.status.text, '等你選')
  assert.equal(h.more, true)
  assert.equal(r.api.ops.value.title, r.friend.nick)
  const person = rig({ caseName: 'person|idle|P|ok' })
  assert.equal(person.api.head.value.more, person.api.ops.value.rows.length + person.api.ops.value.groups.length > 0)
})

test('標題列：看終端的切換鈕取窗格自己的（只有能看遠端的才有），按了走窗格的 showTerm／showMsgs', () => {
  const calls = []
  const r = rig({ pane: { mSwitch: true, mToggle: { label: '終端', line: 'term' }, remoteShown: false, showTerm: () => calls.push('term'), showMsgs: () => calls.push('msgs') } })
  assert.deepEqual(r.api.head.value.term, { label: '終端', line: 'term', on: false })
  r.api.toggleTerm()
  r.paneState.remoteShown = true
  assert.equal(r.api.head.value.term.on, true)
  r.api.toggleTerm()
  assert.deepEqual(calls, ['term', 'msgs'])
  const none = rig()
  assert.equal(none.api.head.value.term, null)
  none.api.toggleTerm()
})

test('離線的成員：群組才有按鈕；點一列走窗格的 jumpMember（找不到夥伴時由窗格在輸入列下方說明），沒有成員鍵的不動', () => {
  const r = rig({ caseName: 'room|idle|P|ok' })
  r.friend.offline = [{ key: 'k1', label: '小乙' }, { label: '小丙' }]
  const h = r.api.head.value
  assert.equal(h.offline.label, '2 人離線')
  r.api.toggleOffline()
  assert.equal(r.api.offlineOpen.value, true)
  r.api.pickOffline({ key: '', label: '小丙' })
  assert.deepEqual(r.calls.jump, [], '沒有成員鍵的列不能點')
  assert.equal(r.api.offlineOpen.value, true)
  r.api.pickOffline({ key: 'k1', label: '小乙' })
  assert.deepEqual(r.calls.jump, ['k1'])
  assert.equal(r.api.offlineOpen.value, false)
  const one = rig()
  assert.equal(one.api.head.value.offline, null, '一對一沒有離線成員按鈕')
})

test('⋯ 選單：打開時重查電腦狀況；選管理項目走名單頁同一個對話框出口、選群組項目走群組出口，選完就收起', () => {
  const r = rig()
  r.api.openOps()
  assert.equal(r.api.opsOpen.value, true)
  assert.equal(r.calls.refresh >= 1, true)
  const row = r.api.ops.value.rows.find(x => x.ok)
  assert.ok(row, '情境裡要有可按的管理項目')
  r.api.pickOps({ kind: 'op', key: row.key })
  assert.deepEqual(r.calls.runOp, [[r.friend.id, row.key]])
  assert.equal(r.api.opsOpen.value, false)
  r.api.openOps()
  const g = r.api.ops.value.groups[0]
  assert.ok(g, '情境裡要有群組項目（邀請別人加入）')
  r.api.pickOps({ kind: 'group', key: g.key })
  assert.deepEqual(r.calls.openGroup, [[r.friend.id, g.key]])
  assert.equal(r.api.opsOpen.value, false)
})

test('離線夥伴可喚醒時標題列有喚醒鈕，按了走管理項目的喚醒', () => {
  const r = rig({ caseName: 'claude|offline|P|ok', skin: 'line' })
  assert.equal(r.api.head.value.wake, true)
  r.api.wake()
  assert.deepEqual(r.calls.runOp, [[r.friend.id, 'resume']])
  const aero = rig({ caseName: 'claude|offline|P|ok', skin: 'aero' })
  assert.equal(aero.api.head.value.wake, false, 'Aero 外觀沒有標題列的喚醒鈕（與手機一致）')
})

test('用量抽屜：按用量列升起、關掉時把「再按一次確認」歸零；⋯ 選單開著時不升起；換對話就收起', async () => {
  const r = rig({ pane: { usageV: { mode: 'none', none: '無用量資料' } } })
  r.api.openOps()
  r.api.openUsage()
  assert.equal(r.api.usageOpen.value, false, '⋯ 選單開著時不再疊一個抽屜')
  r.api.closeOps()
  r.api.openUsage()
  assert.equal(r.api.usageOpen.value, true)
  r.api.sinceUsage()
  assert.equal(r.calls.since, 1); assert.equal(r.api.recalcUsage, undefined, '抽屜校準拿掉（#2754），不再接 recalc')
  r.api.closeUsage()
  assert.equal(r.api.usageOpen.value, false)
  assert.equal(r.calls.sinceReset, 1)
  r.api.openUsage()
  r.ui.active = 'P/other'
  await nextTick()
  assert.equal(r.api.usageOpen.value, false, '換了對話對象，抽屜過時了')
  const room = rig({ caseName: 'room|idle|P|ok', pane: { usageV: { mode: 'none' } } })
  assert.equal(room.api.usageView.value, null, '群組沒有用量')
})

test('用量列開關：和手機同一個本機設定、預設開；關掉後窗格不顯示用量列、⋯ 多一列「用量」，選了收起選單並升起抽屜', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const data = new Map()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) } })
  try {
    const r = rig({ pane: { usageV: { mode: 'none' } } })
    assert.equal(r.api.usageBar.value, true)
    assert.equal(r.api.paneProps.value.usageBar, true)
    assert.equal(r.api.ops.value.usage, null, '用量列開著時 ⋯ 沒有「用量」')
    r.api.setUsageBar(false)
    assert.equal(data.get('asnUsageBar'), 'off', '存在手機同一個鍵')
    assert.equal(r.api.paneProps.value.usageBar, false)
    assert.deepEqual(r.api.ops.value.usage, { label: USAGE_TEXT.sheetTitle })
    r.api.openOps()
    r.api.pickOps({ kind: 'usage', key: 'usage' })
    assert.equal(r.api.opsOpen.value, false)
    assert.equal(r.api.usageOpen.value, true)
    assert.equal(rig().api.paneProps.value.usageBar, false, '重開仍是關的')
    assert.equal(rig({ caseName: 'room|idle|P|ok' }).api.ops.value.usage, null, '群組沒有用量')
    r.api.setUsageBar(true)
    assert.equal(r.api.ops.value.usage, null)
    assert.equal(data.get('asnUsageBar'), 'on')
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage
  }
})

test('外觀頁：只有窄版把用量列開關交給設定頁，勾選改了發事件回到窄版的開關；寬版不顯示這一項', async () => {
  const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
  const wide = mountComponent(SettingsPanel, { st: { skin: 'aero' }, catKey: 'look' })
  const narrow = mountComponent(SettingsPanel, { st: { skin: 'aero' }, catKey: 'look', usageBar: false })
  try {
    assertNoEl(wide, '.asn-look-usage')
    assert.equal(narrow.find('.asn-look-usage [role="switch"]').getAttribute('aria-checked'), 'false')
    await narrow.trigger(narrow.find('.asn-look-usage [role="switch"]'), 'click')
    assert.deepEqual(narrow.emitted('usage-bar'), [[true]])
  } finally { wide.unmount(); narrow.unmount() }
  assert.match(read('pages/list/list.html'), /<settings-panel [^>]*:usage-bar="paneOnly !== '' \? narrow\.usageBar : null"[^>]*@usage-bar="narrow\.setUsageBar">/)
})

test('Esc：先收用量抽屜，再收 ⋯ 選單，再收離線名單', () => {
  const r = rig({ pane: { usageV: { mode: 'none' } } })
  const esc = () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
  r.api.openOps(); r.api.toggleOffline()
  esc()
  assert.equal(r.api.opsOpen.value, false)
  assert.equal(r.api.offlineOpen.value, true)
  esc()
  assert.equal(r.api.offlineOpen.value, false)
})

test('手機樣式表只在窄版對話頁啟用：進對話開、回名單關；找不到那個 link 就回 false', async () => {
  const link = document.createElement('link')
  link.id = NARROW_PHONE_CSS_ID; link.rel = 'stylesheet'; link.media = 'not all'
  document.head.appendChild(link)
  try {
    const r = rig({ column: 'list' })
    assert.equal(link.media, 'not all')
    r.paneOnly.value = 'chat'
    assert.equal(link.media, 'all', '進窄版對話頁：同一個週期內就啟用，不等下一幀')
    r.paneOnly.value = 'list'
    assert.equal(link.media, 'not all')
  } finally { link.remove() }
  assert.equal(setNarrowPhoneCss(true), false)
})

test('寬版設備詳情（#3494 第 3 步）只開手機樣式表本體：頁面層級那一份不開，離開詳情就關', () => {
  const base = document.createElement('link'), page = document.createElement('link')
  base.id = NARROW_PHONE_CSS_ID; page.id = NARROW_PHONE_PAGE_CSS_ID
  for (const l of [base, page]) { l.rel = 'stylesheet'; l.media = 'not all'; document.head.appendChild(l) }
  try {
    const shown = ref(false)
    const r = rig({ column: '', deviceCss: () => shown.value })
    assert.deepEqual([base.media, page.media], ['not all', 'not all'])
    shown.value = true
    assert.deepEqual([base.media, page.media], ['all', 'not all'], '寬版看設備詳情：只開本體，html、body 的背景與高度不能跟著進寬版')
    shown.value = false
    assert.deepEqual([base.media, page.media], ['not all', 'not all'], '離開詳情（切到聊天分頁、回設備列表）就關')
    r.paneOnly.value = 'chat'
    assert.deepEqual([base.media, page.media], ['all', 'all'], '窄版對話頁照舊兩份都開')
    shown.value = true
    r.paneOnly.value = 'list'
    assert.deepEqual([base.media, page.media], ['all', 'not all'], '窄版回名單時兩份各依自己的條件：詳情還開著就只留本體')
  } finally { base.remove(); page.remove() }
})

function wideRig() {
  const ui = reactive({ tabs: [], active: '', pinnedChat: [], panel: { setting: '' } })
  const deviceTree = ref([{ key: 'H' }, { key: 'Q' }])
  const wide = useWideDevice({ ui, paneOnly: ref(''), view: ref('chat'), deviceTree, tabId: panelTabId('setting'), catOf: () => normalizeCatKey(ui.panel.setting) })
  const open = key => { ui.panel.setting = key; Object.assign(ui, openChatTab(ui, panelTabId('setting'), ui.pinnedChat)) }
  const close = () => { Object.assign(ui, closeChatTab(ui, panelTabId('setting'))) }
  return { ui, deviceTree, wide, open, close }
}

test('寬版設備詳情：關掉設定分頁（走 closeChatTab，ui.panel.setting 不會被清）就清掉選的那台，下次開設定回到設備列表', () => {
  const w = wideRig()
  w.open('devices')
  w.wide.dev.value = 'Q'
  assert.equal(w.wide.shown.value, true)
  w.close()
  assert.equal(w.ui.panel.setting, 'devices', '前提：關分頁不會清類別，所以不能只監看 ui.panel.setting')
  assert.equal(w.wide.dev.value, '')
  assert.equal(w.wide.shown.value, false)
  w.open('devices')
  assert.equal(w.wide.dev.value, '', '重新開設定→設備，停在列表，不跳回上次那台')
  assert.equal(w.wide.shown.value, false)
})

test('寬版設備詳情：在設定裡換去別的類別就清掉選的那台，換回設備是列表；切去聊天分頁不誤清', () => {
  const w = wideRig()
  w.open('devices')
  w.wide.dev.value = 'Q'
  w.ui.active = 'someone'
  assert.equal(w.wide.dev.value, 'Q', '設定分頁還開著、只是切去聊天：選的那台保留')
  assert.equal(w.wide.shown.value, false, '不在設定分頁上，不算在看詳情')
  w.ui.active = panelTabId('setting')
  assert.equal(w.wide.shown.value, true)
  w.ui.panel.setting = 'look'
  assert.equal(w.wide.dev.value, '')
  w.ui.panel.setting = 'devices'
  assert.equal(w.wide.dev.value, '')
  assert.equal(w.wide.shown.value, false)
})

test('寬版設備詳情：正在看的那台從名單消失，選的那台與手機樣式一起收掉；別台消失不受影響', () => {
  const base = document.createElement('link'), page = document.createElement('link')
  base.id = NARROW_PHONE_CSS_ID; page.id = NARROW_PHONE_PAGE_CSS_ID
  for (const l of [base, page]) { l.rel = 'stylesheet'; l.media = 'not all'; document.head.appendChild(l) }
  try {
    const w = wideRig()
    rig({ column: '', deviceCss: () => w.wide.shown.value })
    w.open('devices')
    w.wide.dev.value = 'Q'
    assert.equal(base.media, 'all')
    w.deviceTree.value = [{ key: 'H' }]
    assert.equal(w.wide.dev.value, '')
    assert.equal(w.wide.shown.value, false)
    assert.deepEqual([base.media, page.media], ['not all', 'not all'], '詳情退回列表時，手機樣式不能繼續開著')
    w.wide.dev.value = 'H'
    w.deviceTree.value = [{ key: 'H' }, { key: 'X' }]
    assert.equal(w.wide.dev.value, 'H', '別台出現、消失都不影響正在看的這台')
    assert.equal(base.media, 'all')
  } finally { base.remove(); page.remove() }
})

test('手機上別台夥伴的對話有「終端」入口（#3186 h1）：窗格照清單頁的綁法掛上去，看得到那段對話就問那台能不能看', async () => {
  const r = rig({ isPhone: true })
  const asked = []
  const remoteViewApi = { available: async node => { asked.push(node); return true } }
  const m = mountComponent(ChatPane, V => V.reactive({
    friend: r.friend, log: [], selfNode: 'S', remoteViewApi, active: true,
    get viewActive() { return r.api.viewActive(r.friend.id) },
    ...r.api.paneProps.value,
  }))
  try {
    for (let i = 0; i < 10; i++) { await new Promise(res => setImmediate(res)); await m.nextTick() }
    assert.deepEqual(asked, ['P'])
    assert.equal(m.find('.m-term-switch')?.getAttribute('aria-label'), '終端')
  } finally {
    m.unmount()
  }
})

test('手機的「對話看得到」：清單頁在前或看別的分頁就不算（離開就結束觀看）；電腦窄版不給，照舊看 active', () => {
  const r = rig({ isPhone: true })
  assert.equal(r.api.viewActive(r.friend.id), true)
  assert.equal(r.api.viewActive(r.other.id), false, '沒在看的那個分頁')
  r.paneOnly.value = 'list'
  assert.equal(r.api.viewActive(r.friend.id), false, '回到名單')
  assert.equal(rig().api.viewActive('P/other'), null)
  assert.equal(rig({ isPhone: false }).api.viewActive('P/other'), null)
})

test('接線：list.html 只在對話區一處掛手機元件（標題列＋選單＋用量抽屜），分頁列在窄版對話頁換掉，窗格參數整包一處綁', () => {
  const html = read('pages/list/list.html')
  assert.equal(html.split('<asn-phone-chat-head').length - 1, 1)
  assert.equal(html.split('<asn-phone-ops-sheet').length - 1, 1)
  assert.equal(html.split('<usage-sheet').length - 1, 1)
  assert.match(html, /<div class="tabbar" role="tablist" v-if="!narrow\.friend && paneOnly !== 'list'" /, '窄版對話頁與停在清單時沒有分頁列，其他畫面照舊')
  assert.match(html, /<div class="chat-stack" :class="narrow\.stackClass">\s*<template v-if="narrow\.friend">\s*<asn-phone-chat-head /, '標題列是對話區裡 m-chat 的第一個子元素，和手機的 section.m-chat 裡標題列在窗格前面同一個結構')
  assert.equal(html.split('v-bind="narrow.paneProps"').length - 1, 1, '手機參數整包只在窗格那一處綁')
  assert.match(html, /v-bind="narrow\.paneProps" @usage-open="narrow\.openUsage" @urls-open="narrow\.openUrls" @viewer="open => narrow\.onViewer\(t\.id, open\)" :ref="paneRef\(t\.id\)"/)
  assert.match(html, /:active="view === 'chat' && t\.id === ui\.active" :view-active="narrow\.viewActive\(t\.id\)" /)
  assert.match(html, /<section class="chat-area" :class="\{ 'm-body': narrow\.friend \}"/)
  assert.match(html, /<link id="narrow-phone-css" rel="stylesheet" href="..\/..\/themes\/base\/mobile\.css" media="not all">/)
  const js = read('pages/list/list.js')
  assert.match(js, /const narrow = reactive\(useNarrowChat\(\{ ui, paneOnly, mergedTabs, skin, askBox: deskAsk\.askBox, paneOf: deskAsk\.paneOf, opsCtx: buddyOpsCtx, refreshOpsCtx, runOp: openPartnerOpFor, openGroup: openGroupMenu, voice: readAloud, caps, isPhone, sheetNav: \{ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate \}, extraPhoneCss: [^\n]+, selfNode: \(\) => info\.node \}\)\)/)
  assert.match(js, /\n      narrow,\n/)
  for (const n of ['asn-phone-chat-head', 'asn-phone-ops-sheet', 'usage-sheet']) assert.ok(js.includes(`app.component('${n}'`), `${n} 要註冊`)
})
