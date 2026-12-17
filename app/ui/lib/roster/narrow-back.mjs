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

export function createNarrowBack({ history, isNarrow, column, hasChat, showList, showChat, showChatOf = () => false, setSheet = () => {}, phone = () => false }) {
  const gate = createHistoryGate(history)
  let pushed = isChatState(history.state)
  let here = jumpOf(history.state)
  let sheetPushed = false
  let tabs = null
  let tabHeld = history.state?.[NARROW_TAB_MARK] === true
  let holding = null
  const put = (state, replace = false) => (replace ? history.replaceState(state, '') : history.pushState(state, ''))

  function syncTab() {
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
    if (isNarrow() && !pushed) { put({ [KEY]: NARROW_CHAT }); pushed = true; here = null }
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
    if (here) gate.go({ list: true }, -2)
    else gate.back({ list: true })
  }

  function hold() {
    if (isNarrow() || !phone()) return enter()
    let released = false
    const release = () => {
      released = true
      if (holding === release) holding = null
      if (history.state?.[PHONE_HOLD_MARK] === true && !gate.busy()) gate.back({ hold: true })
    }
    const record = () => {
      if (released) return
      if (gate.busy()) { void gate.whenSettled().then(record); return }
      showChat()
      if (history.state?.[PHONE_HOLD_MARK] !== true) put({ [PHONE_HOLD_MARK]: true })
    }
    holding = release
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
    if (isNarrow()) {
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
    if (!holding && state?.[PHONE_HOLD_MARK] === true) { gate.back({ hold: true }); return }
    gate.settle()
    syncTab()
  }

  return { enter, hold, jump, back, onPop, pushSheet, useTabs, syncTab, pushed: () => pushed, jumped: () => here, busy: gate.busy, whenSettled: gate.whenSettled }
}
