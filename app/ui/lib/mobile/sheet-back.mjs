import { createSheetCloser } from './sheet-closer.mjs'

const openStates = new WeakMap()
const statesOf = nav => { if (!openStates.has(nav)) openStates.set(nav, new Map()); return openStates.get(nav) }

export function createSheetHold({ record, nav, push, gate }) {
  const held = Vue.ref(false)
  let close = null
  const sheet = bindSheetBack({ record, nav, push, gate, isOpen: () => held.value, onBack: () => close?.() })
  return onBack => {
    if (!sheet.open()) return null
    close = onBack
    held.value = true
    return () => { close = null; held.value = false }
  }
}

export function afterSheetRecord(nav, record, run) {
  const { watch, nextTick } = Vue
  if (nav?.sheet !== record) { run(); return }
  const stop = watch(() => nav.sheet, s => {
    if (s === record) return
    stop()
    void nextTick(run)
  })
}

export function bindSheetBack({ record, nav, push, gate, isOpen, onBack }) {
  const { watch } = Vue
  const closer = createSheetCloser({ sheet: record, nav, fourthNav: gate, who: () => '', gone: () => !isOpen() })
  watch(() => nav.sheet, s => { if (s !== record) void onBack() })
  watch(isOpen, on => { if (!on) closer.autoClose() })
  const states = statesOf(nav)
  states.set(record, isOpen)
  const open = () => !nav.sheet && push(record) !== false
  function openSoon(show, ok = () => true) {
    if (!ok()) return false
    if (open()) { show(); return true }
    if (states.get(nav.sheet)?.() !== false) return false
    afterSheetRecord(nav, nav.sheet, () => { if (ok() && open()) show() })
    return true
  }
  return { open, openSoon }
}
