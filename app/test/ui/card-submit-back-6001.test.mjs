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
const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise(done => setTimeout(done, 0)); await nextTick() } }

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

const A = { id: '6f1c2a90-3b7d-4e1a-9c55-0d8e7f2b4a11', short: '6f1c2a90', seq: 42, summary: '把首頁的活動橫幅換成 12 月的新圖', ai: 'x:3f9a1c77-2b44-4d8e-a1f0-5c6b7d8e9f00', ai_name: '網站夥伴', expires_at: '2026-12-23T08:00:00.123456+00:00', ask: 9, exec: 3 }
const B = { ...A, id: '0a2b4c6d-8e0f-4a1b-9c3d-5e7f9a1b3c5d', short: '0a2b4c6d', seq: 50, summary: '把聯絡頁的電話換新' }

function cardRig() {
  assert.ok(CASE, '對照表少了 claude|idle|P|ok')
  const sheet = sheetRig()
  const ui = reactive({ active: CASE.friend.id })
  const cards = reactive({ list: [], busy: false })
  const skipped = []
  const paneState = reactive({ keyRowShown: true, urlRow: urlRowView(['https://claude.ai/a', 'https://claude.ai/b']), openLogin() {}, jumpMember() {}, usageSince() {}, usageRecalc() {}, usageSinceReset() {} })
  const api = useNarrowChat({
    ui, paneOnly: ref('chat'), mergedTabs: ref([CASE.friend]), skin: ref('aero'), askBox: ref(null),
    paneOf: id => (id === CASE.friend.id ? paneState : null),
    opsCtx: computed(() => CASE.ctx), refreshOpsCtx() {}, runOp() {}, openGroup() {},
    voice: { state: { mic: { phase: 'idle' }, tts: { error: '' } }, speak() {} },
    sheetNav: sheet.sheetNav, caps: capsDesktop,
    cardView: id => (id === CASE.friend.id && cards.list.length ? { request: cards.list[0], busy: cards.busy, error: '', gone: false } : null),
    skipCard: (id, reqId) => { skipped.push([id, reqId]); cards.list = cards.list.filter(q => q.id !== reqId) },
  })
  const records = () => sheet.depth()
  return { api, cards, skipped, sheet, records }
}

test('返回鍵：請求跳出時推一筆記錄；按返回只略過這一筆、不送決定，記錄退乾淨', async () => {
  const t = cardRig()
  try {
    t.cards.list = [A]
    await settle()
    assert.deepEqual([t.sheet.nav.sheet, t.records()], ['card-submit', 2])
    t.sheet.press()
    await settle()
    assert.deepEqual(t.skipped, [[CASE.friend.id, A.id]])
    assert.deepEqual([t.sheet.nav.sheet, t.records()], ['', 1], '人還在對話')
  } finally { t.sheet.end() }
})

test('返回鍵：同一群組有兩筆，略過第一筆後第二筆接著跳，返回鍵照樣收得到', async () => {
  const t = cardRig()
  try {
    t.cards.list = [A, B]
    await settle()
    t.sheet.press()
    await settle()
    assert.deepEqual([t.sheet.nav.sheet, t.records()], ['card-submit', 2], '第二筆也有記錄')
    t.sheet.press()
    await settle()
    assert.deepEqual(t.skipped.map(([, id]) => id), [A.id, B.id])
    assert.deepEqual([t.sheet.nav.sheet, t.records()], ['', 1])
  } finally { t.sheet.end() }
})

test('返回鍵：送出成功、請求收掉時記錄自己退掉，不會再略過別筆', async () => {
  const t = cardRig()
  try {
    t.cards.list = [A]
    await settle()
    t.cards.list = []
    await settle()
    assert.equal(t.sheet.pending(), 1, '自動退一筆')
    t.sheet.flush()
    await settle()
    assert.deepEqual([t.sheet.nav.sheet, t.records(), t.skipped], ['', 1, []])
  } finally { t.sheet.end() }
})

test('返回鍵：送出中按返回不略過，框留著、記錄補回去', async () => {
  const t = cardRig()
  try {
    t.cards.list = [A]
    await settle()
    t.cards.busy = true
    t.sheet.press()
    await settle()
    assert.deepEqual(t.skipped, [])
    assert.deepEqual([t.sheet.nav.sheet, t.records()], ['card-submit', 2])
  } finally { t.sheet.end() }
})

test('返回鍵：請求跳出時別的抽屜開著，等那個收起再補推記錄', async () => {
  const t = cardRig()
  try {
    t.api.openUrls()
    await settle()
    assert.equal(t.sheet.nav.sheet, 'linkpick')
    t.cards.list = [A]
    await settle()
    assert.equal(t.sheet.nav.sheet, 'linkpick', '先不搶')
    t.sheet.press()
    await settle()
    assert.deepEqual([t.sheet.nav.sheet, t.records(), t.skipped], ['card-submit', 2, []], '網址抽屜收起後補推，請求沒被略過')
  } finally { t.sheet.end() }
})
