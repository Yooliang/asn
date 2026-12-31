import { afterSheetRecord, bindSheetBack } from '../../lib/mobile/sheet-back.mjs'

export function usePlusMenu(sheetNav, run) {
  const st = Vue.reactive({ open: false, toggle, close, pick })
  const sheet = bindSheetBack({ record: 'plus', nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => st.open, onBack: close })
  function close() { st.open = false }
  function toggle() {
    if (st.open) close()
    else sheet.openSoon(() => { st.open = true })
  }
  function pick(op) {
    close()
    afterSheetRecord(sheetNav.nav, 'plus', () => run(op))
  }
  return st
}
