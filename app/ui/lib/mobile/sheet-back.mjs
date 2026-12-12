import { createSheetCloser } from './sheet-closer.mjs'

export function bindSheetBack({ record, nav, push, gate, isOpen, onBack }) {
  const { watch } = Vue
  const closer = createSheetCloser({ sheet: record, nav, fourthNav: gate, who: () => '', gone: () => !isOpen() })
  watch(() => nav.sheet, s => { if (s !== record) void onBack() })
  watch(isOpen, on => { if (!on) closer.autoClose() })
  return {
    open() {
      if (nav.sheet) return false
      push(record)
      return true
    },
  }
}
