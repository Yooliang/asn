import { createSheetCloser } from './sheet-closer.mjs'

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
  return {
    open() {
      if (nav.sheet) return false
      return push(record) !== false
    },
  }
}
