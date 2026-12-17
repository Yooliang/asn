import { after } from 'node:test'
import assert from 'node:assert/strict'
import { cases } from '../partner-menu-cases.mjs'
import { mountComponent } from './render.mjs'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { useNarrowChat } = await import('../../ui/pages/list/use-narrow-chat.mjs')
export const { reactive, ref, computed, nextTick } = probe.Vue
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

export const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await nextTick() } }
export const CASE = new Map(cases().map(c => [c.name, c])).get('claude|idle|P|ok')
const USAGE_V = { mode: 'none', none: '無用量資料' }

export function rig({ narrow = true, column = 'chat' } = {}) {
  const entries = [{ state: null }]
  let idx = 0
  const queue = []
  const history = {
    get state() { return entries[idx].state },
    pushState(s) { entries.splice(idx + 1); entries.push({ state: structuredClone(s) }); idx = entries.length - 1 },
    replaceState(s) { entries[idx] = { state: structuredClone(s) } },
    back() { queue.push(-1) },
    go(d) { if (d) queue.push(d) },
  }
  const env = { narrow, column }
  const nav = reactive({ sheet: '' })
  const back = createNarrowBack({ history, isNarrow: () => env.narrow, column: () => (env.narrow ? env.column : ''), hasChat: () => true, showList() { env.column = 'list' }, showChat() { env.column = 'chat' }, setSheet: record => { nav.sheet = record } })
  const fourthSt = reactive(narrowFourthState())
  const fourth = createNarrowFourth({ history, st: fourthSt, isNarrow: () => env.narrow, column: () => (env.narrow ? env.column : ''), showList() { env.column = 'list' } })
  const more = []
  const flush = () => {
    while (queue.length) {
      const to = Math.max(0, Math.min(entries.length - 1, idx + queue.shift()))
      if (to === idx) continue
      idx = to
      back.onPop(entries[idx].state)
      fourth.onPop(entries[idx].state)
      for (const onPop of more) onPop(entries[idx].state)
    }
  }
  const had = Object.getOwnPropertyDescriptor(globalThis, 'history')
  Object.defineProperty(globalThis, 'history', { value: history, configurable: true, writable: true })
  return {
    env, nav, back, fourth, fourthSt, flush, history, onPop: f => more.push(f),
    sheetNav: { nav, push: record => back.pushSheet(record), gate: { busy: () => back.busy() || fourth.busy(), whenSettled: () => Promise.all([back.whenSettled(), fourth.whenSettled()]).then(() => {}) } },
    depth: () => idx,
    pending: () => queue.length,
    records: record => entries.slice(0, idx + 1).filter(e => e.state?.asnNarrowSheet === record).length,
    press: () => { history.back(); flush() },
    end: () => { if (had) Object.defineProperty(globalThis, 'history', had); else delete globalThis.history },
  }
}

export function usageRig({ pane = 'chat', runOp = () => {} } = {}) {
  assert.ok(CASE, '對照表少了 claude|idle|P|ok')
  const t = rig()
  t.back.enter()
  const resets = []
  const closedViewers = []
  const other = { id: 'P/other', nick: 'other', node: 'P', status: 'idle', partnerId: 'p_00000000000000000099' }
  const ui = reactive({ active: CASE.friend.id })
  const paneOnly = ref(pane)
  const panes = new Map([CASE.friend.id, other.id].map(id => [id, reactive({ usageV: USAGE_V, keyRowShown: false, urlRow: null, jumpMember() {}, usageSince() {}, usageRecalc() {}, usageSinceReset() { resets.push(ui.active) }, closeViewer() { closedViewers.push(id); api.onViewer(id, false) } })]))
  const paneState = panes.get(CASE.friend.id)
  const api = useNarrowChat({
    ui, paneOnly, mergedTabs: ref([CASE.friend, other]), skin: ref('aero'), askBox: ref(null),
    paneOf: id => panes.get(id), opsCtx: computed(() => CASE.ctx), refreshOpsCtx() {}, runOp, openGroup() {},
    voice: { state: { mic: { phase: 'idle' }, tts: { error: '' } }, speak() {} },
    sheetNav: t.sheetNav,
  })
  return { ...t, api, ui, paneState, paneOnly, resets, closedViewers }
}
