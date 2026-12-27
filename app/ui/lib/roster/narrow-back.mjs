import { createHistoryGate } from '../core/history-gate.mjs'

export const NARROW_CHAT = 'narrow-chat'
export const NARROW_HOME_MARK = 'asnNarrowHome'
export const NARROW_TAB_MARK = 'asnNarrowTab'
export const PHONE_HOLD_MARK = 'asnPhoneHold'
const HOME_TAB = 'partners'
const TABS_WITH_BACK = ['settings', 'notice']
const KEY = 'asnNarrow'
const isChatState = s => s?.[KEY] === NARROW_CHAT
const jumpOf = s => (isChatState(s) && s.jumpFrom && s.jumpTo ? { from: s.jumpFrom, to: s.jumpTo } : null)
const isColumnRecord = s => !s?.asnNarrowSheet && (Boolean(s?.[KEY]) || s?.[NARROW_TAB_MARK] === true)

export function createNarrowBack({ history, isNarrow, column, hasChat, showList, showChat, showChatOf = () => false, setSheet = () => {}, phone = () => false, releaseFourth = () => {}, under = () => 0 }) {
  const gate = createHistoryGate(history)
  let pushed = isChatState(history.state)
  let here = jumpOf(history.state)
  let sheetPushed = false
  let tabs = null
  let tabHeld = history.state?.[NARROW_TAB_MARK] === true
  const holds = new Set()
  let owed = false
  let seenChat = false
  let wasNarrow = isNarrow()
  const put = (state, replace = false) => (replace ? history.replaceState(state, '') : history.pushState(state, ''))

  function shed() {
    if (gate.busy() || isNarrow() || !phone() || !isColumnRecord(history.state)) return false
    gate.back({ shed: true })
    return true
  }

  function keepHold() {
    if (holds.size && !isNarrow() && history.state?.[PHONE_HOLD_MARK] !== true) put({ [PHONE_HOLD_MARK]: true })
  }

  function toColumn() {
    owed = false
    if (!isNarrow() || column() !== 'chat' || pushed) return
    if (history.state?.asnNarrowSheet) { owed = true; return }
    put({ [KEY]: NARROW_CHAT }, history.state?.[PHONE_HOLD_MARK] === true)
    pushed = true
    here = null
  }

  const catchUp = () => { if (gate.busy()) owed = true; else toColumn() }

  function relayout() {
    const narrow = isNarrow()
    if (narrow === wasNarrow) return
    wasNarrow = narrow
    if (!phone()) return
    if (!narrow) { releaseFourth(); shed(); return }
    catchUp()
  }

  function leaveGoneChat() {
    if (column() === 'chat') seenChat = true
    if (!seenChat || !pushed || sheetPushed || gate.busy() || !isNarrow() || column() !== 'list' || hasChat()) return
    seenChat = false
    back()
  }

  function syncTab() {
    leaveGoneChat()
    if (!tabs) return
    if (tabs.others.busy()) { void tabs.others.whenSettled().then(syncTab); return }
    if (!isNarrow() || column() !== 'list') return
    if (!tabHeld && TABS_WITH_BACK.includes(tabs.top())) {
      put({ ...history.state, [NARROW_HOME_MARK]: true }, true)
      put({ [NARROW_TAB_MARK]: true })
      tabHeld = true
    } else if (tabHeld && tabs.top() === HOME_TAB && history.state?.[NARROW_TAB_MARK]) {
      tabHeld = false
      gate.back({ tab: true })
    }
  }

  const useTabs = next => { tabs = next }

  function enter() {
    if (gate.busy()) { void gate.whenSettled().then(enter); return }
    showChat()
    if (isNarrow() && (!pushed || (history.state?.[KEY] && !isChatState(history.state)))) { put({ [KEY]: NARROW_CHAT }); pushed = true; here = null }
  }

  function jump(from, to) {
    if (!from || !to || from === to || gate.busy() || sheetPushed || !isNarrow() || column() !== 'chat') return false
    const record = { [KEY]: NARROW_CHAT, jumpFrom: from, jumpTo: to }
    if (!here && !pushed) put({ [KEY]: NARROW_CHAT })
    put(record, !!here)
    pushed = true
    here = { from, to }
    return true
  }

  function back() {
    if (gate.busy()) return
    if (!isNarrow() || !pushed) { showList(); return }
    const steps = (here ? 2 : 1) + under()
    if (steps > 1) gate.go({ list: true }, -steps)
    else gate.back({ list: true })
  }

  function hold() {
    if (!phone()) return enter()
    const release = () => {
      if (!holds.delete(release) || gate.busy()) return
      if (holds.size) { if (!history.state?.asnNarrowSheet) keepHold() }
      else if (history.state?.[PHONE_HOLD_MARK] === true) gate.back({ hold: true })
    }
    const record = () => {
      if (!holds.has(release)) return
      if (gate.busy()) { void gate.whenSettled().then(record); return }
      if (isNarrow()) { enter(); return }
      showChat()
      keepHold()
    }
    holds.add(release)
    record()
    return release
  }

  function pushSheet(record) {
    if (gate.busy() || !(isNarrow() || phone())) return false
    put(pushed ? { [KEY]: NARROW_CHAT, asnNarrowSheet: record } : { asnNarrowSheet: record })
    sheetPushed = true
    here = null
    setSheet(record)
    return true
  }

  function onPop(state) {
    const then = gate.take()
    const fromSheet = sheetPushed
    const left = here
    sheetPushed = false
    setSheet('')
    pushed = isChatState(state)
    here = jumpOf(state)
    if (!pushed) seenChat = false
    if (then?.shed) { tabHeld = false; owed = owed || isNarrow() }
    else if (isNarrow()) {
      if (then?.list) showList()
      else if (left && !here && pushed && !fromSheet) { if (!showChatOf(left.from)) gate.back({ list: true }) }
      else if (here && !left && !fromSheet && column() === 'chat') showChatOf(here.to)
      else if (!pushed && column() === 'chat' && !fromSheet) showList()
      else if (pushed && column() === 'list' && hasChat()) showChat()
    }
    if (tabHeld && state?.[NARROW_HOME_MARK]) {
      tabHeld = false
      tabs.goHome()
    }
    if (!holds.size && state?.[PHONE_HOLD_MARK] === true) { gate.back({ hold: true }); return }
    if (shed()) return
    if (then?.shed) keepHold()
    if (owed) toColumn()
    gate.settle()
    syncTab()
  }

  return { enter, hold, jump, back, onPop, pushSheet, useTabs, syncTab, relayout, catchUp, pushed: () => pushed, jumped: () => here, busy: gate.busy, whenSettled: gate.whenSettled }
}
