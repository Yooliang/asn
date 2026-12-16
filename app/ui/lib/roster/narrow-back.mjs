import { createHistoryGate } from '../core/history-gate.mjs'

export const NARROW_CHAT = 'narrow-chat'
const KEY = 'asnNarrow'
const isChatState = s => s?.[KEY] === NARROW_CHAT
const jumpOf = s => (isChatState(s) && s.jumpFrom && s.jumpTo ? { from: s.jumpFrom, to: s.jumpTo } : null)

export function createNarrowBack({ history, isNarrow, column, hasChat, showList, showChat, showChatOf = () => false, setSheet = () => {} }) {
  const gate = createHistoryGate(history)
  let pushed = isChatState(history.state)
  let here = jumpOf(history.state)
  let sheetPushed = false
  const put = (state, replace = false) => (replace ? history.replaceState(state, '') : history.pushState(state, ''))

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

  function pushSheet(record) {
    if (gate.busy() || !isNarrow()) return false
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
    gate.settle()
  }

  return { enter, jump, back, onPop, pushSheet, pushed: () => pushed, jumped: () => here, busy: gate.busy, whenSettled: gate.whenSettled }
}
