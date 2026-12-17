import { createHistoryGate } from '../core/history-gate.mjs'

export const NARROW_HOME_MARK = 'asnNarrowHome'
export const NARROW_TAB_MARK = 'asnNarrowTab'
export const NARROW_HOME_TAB = 'partners'
const TABS_WITH_BACK = ['settings', 'notice']

export function createNarrowTabBack({ history, column, top, goHome, others }) {
  const gate = createHistoryGate(history)
  let held = history.state?.[NARROW_TAB_MARK] === true

  function sync() {
    if (gate.busy()) return
    if (others.busy()) { void others.whenSettled().then(sync); return }
    if (column() !== 'list') return
    if (!held && TABS_WITH_BACK.includes(top())) {
      history.replaceState({ ...history.state, [NARROW_HOME_MARK]: true }, '')
      history.pushState({ [NARROW_TAB_MARK]: true }, '')
      held = true
    } else if (held && top() === NARROW_HOME_TAB && history.state?.[NARROW_TAB_MARK]) {
      held = false
      gate.back(true)
    }
  }

  function onPop(state) {
    gate.take()
    if (held && state?.[NARROW_HOME_MARK]) {
      held = false
      goHome()
    }
    gate.settle()
    sync()
  }

  return { sync, onPop }
}
