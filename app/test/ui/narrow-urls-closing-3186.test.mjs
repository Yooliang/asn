import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { cases } from '../partner-menu-cases.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'
import { urlRowView } from '../../ui/lib/term/term-keys.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { useNarrowChat } = await import('../../ui/pages/list/use-narrow-chat.mjs')
const { reactive, ref, computed, nextTick } = probe.Vue
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const CASE = new Map(cases().map(c => [c.name, c])).get('claude|idle|P|ok')
const URL_A = 'https://claude.ai/oauth/authorize?code=true&state=s'
const URL_B = 'https://platform.claude.com/code/session_01AbCdEf'
const settleUrls = async () => { for (let i = 0; i < 4; i++) { await new Promise(done => setTimeout(done, 0)); await nextTick() } }

function sheetRig() {
  const entries = [{ state: null }]
  let idx = 0
  const queue = []
  const history = {
    get state() { return entries[idx].state },
    pushState(s) { entries.splice(idx + 1); entries.push({ state: structuredClone(s) }); idx = entries.length - 1 },
    back() { queue.push(-1) },
  }
  const nav = reactive({ sheet: '' })
  const back = createNarrowBack({ history, isNarrow: () => true, column: () => 'chat', hasChat: () => true, showList() {}, showChat() {}, setSheet: record => { nav.sheet = record } })
  back.enter()
  const flush = () => { while (queue.length) { queue.shift(); if (idx === 0) continue; idx -= 1; back.onPop(entries[idx].state) } }
  const had = Object.getOwnPropertyDescriptor(globalThis, 'history')
  Object.defineProperty(globalThis, 'history', { value: history, configurable: true, writable: true })
  return {
    nav, back, flush,
    sheetNav: { nav, push: record => back.pushSheet(record), gate: { busy: back.busy, whenSettled: back.whenSettled } },
    depth: () => idx,
    pending: () => queue.length,
    press: () => { history.back(); flush() },
    linkpicks: () => entries.slice(0, idx + 1).filter(e => e.state?.asnNarrowSheet === 'linkpick').length,
    end: () => { if (had) Object.defineProperty(globalThis, 'history', had); else delete globalThis.history },
  }
}

function urlsRig({ sharePane = false, pane = {} } = {}) {
  assert.ok(CASE, '對照表少了 claude|idle|P|ok')
  const opened = []
  const sheet = sheetRig()
  const other = { id: 'P/other', nick: 'other', node: 'P', status: 'idle', partnerId: 'p_00000000000000000099' }
  const ui = reactive({ active: CASE.friend.id })
  const paneState = reactive({
    keyRowShown: true, urlRow: urlRowView([URL_A, URL_B]), openLogin: it => opened.push(it), ...pane,
    jumpMember() {}, usageSince() {}, usageRecalc() {}, usageSinceReset() {},
  })
  const api = useNarrowChat({
    ui, paneOnly: ref('chat'), mergedTabs: ref([CASE.friend, other]), skin: ref('aero'), askBox: ref(null),
    paneOf: id => (id === CASE.friend.id || (sharePane && id === other.id) ? paneState : null),
    opsCtx: computed(() => CASE.ctx), refreshOpsCtx() {}, runOp() {}, openGroup() {},
    voice: { state: { mic: { phase: 'idle' }, tts: { error: '' } }, speak() {} },
    sheetNav: sheet.sheetNav, caps: capsDesktop,
  })
  return { api, ui, paneState, sheet, opened }
}

test('網址抽屜：開著時畫面上的網址不到兩個、遠端畫面結束或換了對話對象，就自動收起並退掉那一筆記錄，不開網址', async () => {
  const scenes = [
    ['畫面上的網址剩一個', t => { t.paneState.urlRow = urlRowView([URL_A]) }],
    ['畫面上的網址都沒了', t => { t.paneState.urlRow = urlRowView([]) }],
    ['遠端畫面結束、按鍵區收起', t => { t.paneState.keyRowShown = false }],
    ['換了對話對象（對方畫面上同樣有兩個網址）', t => { t.ui.active = 'P/other' }],
  ]
  for (const [why, change] of scenes) {
    const t = urlsRig({ sharePane: true })
    try {
      t.api.openUrls()
      assert.equal(t.api.urlsOpen.value, true, why)
      assert.deepEqual([t.sheet.nav.sheet, t.sheet.depth()], ['linkpick', 2], why + '：開抽屜多一筆記錄')
      change(t)
      await settleUrls()
      assert.equal(t.api.urlsOpen.value, false, why + '：抽屜收起')
      assert.equal(t.sheet.pending(), 1, why + '：自動叫了退一筆記錄')
      t.sheet.flush()
      await settleUrls()
      assert.deepEqual([t.sheet.nav.sheet, t.sheet.depth(), t.sheet.linkpicks()], ['', 1, 0], why + '：記錄退乾淨、人還在對話')
      assert.deepEqual(t.opened, [], why + '：不開網址')
    } finally { t.sheet.end() }
  }
})

test('網址抽屜：抽屜已開著、⋯ 選單開著、用量抽屜開著、導覽忙、畫面上不到兩個網址時叫 openUrls，不開抽屜也不推記錄；退完再叫才開', async () => {
  let t = urlsRig()
  try {
    t.api.openUrls()
    await settleUrls()
    assert.equal(t.sheet.depth(), 2)
    t.api.openUrls(); t.api.openUrls()
    await settleUrls()
    assert.deepEqual([t.sheet.depth(), t.sheet.linkpicks()], [2, 1], '已開著再叫不會再推記錄')
    t.sheet.press()
    await settleUrls()
    assert.deepEqual([t.api.urlsOpen.value, t.sheet.nav.sheet, t.sheet.depth()], [false, '', 1], '一次返回就收起，沒有殘留的第二筆')
  } finally { t.sheet.end() }
  t = urlsRig()
  try {
    t.api.openOps()
    assert.equal(t.api.opsOpen.value, true)
    t.api.openUrls()
    await settleUrls()
    assert.deepEqual([t.api.urlsOpen.value, t.sheet.nav.sheet, t.sheet.depth()], [false, 'ops', 2], '⋯ 選單開著時不疊上去')
  } finally { t.sheet.end() }
  t = urlsRig({ pane: { usageV: { mode: 'none', none: '無用量資料' } } })
  try {
    t.api.openUsage()
    assert.equal(t.api.usageOpen.value, true)
    t.api.openUrls()
    await settleUrls()
    assert.deepEqual([t.api.urlsOpen.value, t.sheet.nav.sheet, t.sheet.depth()], [false, 'usage', 2], '用量抽屜開著時不疊上去')
  } finally { t.sheet.end() }
  t = urlsRig({ pane: { urlRow: urlRowView([URL_A]) } })
  try {
    assert.equal(t.api.urlsView.value, null, '只有一個網址：長鈕直接開，沒有抽屜可開')
    t.api.openUrls()
    await settleUrls()
    assert.deepEqual([t.api.urlsOpen.value, t.sheet.nav.sheet, t.sheet.depth()], [false, '', 1])
  } finally { t.sheet.end() }
  t = urlsRig()
  try {
    t.sheet.back.back()
    assert.deepEqual([t.sheet.back.busy(), t.sheet.pending()], [true, 1], '前提：正在退記錄、導覽忙')
    t.api.openUrls()
    await settleUrls()
    assert.deepEqual([t.api.urlsOpen.value, t.sheet.nav.sheet, t.sheet.pending(), t.sheet.depth()], [false, '', 1, 1], '忙的時候不開、不推記錄、不多叫一次退')
    t.sheet.flush()
    await settleUrls()
    assert.equal(t.sheet.back.busy(), false)
    const base = t.sheet.depth()
    t.api.openUrls()
    await settleUrls()
    assert.deepEqual([t.api.urlsOpen.value, t.sheet.nav.sheet, t.sheet.depth()], [true, 'linkpick', base + 1], '退完再叫才開')
  } finally { t.sheet.end() }
})
