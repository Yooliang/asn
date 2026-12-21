import { afterSheetRecord, bindSheetBack } from '../../lib/mobile/sheet-back.mjs'

export function useAddPick(sheetNav) {
  const { reactive } = Vue
  const st = reactive({ vendor: '' })
  const sheet = bindSheetBack({ record: 'add-pick', nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => st.vendor !== '', onBack: () => { st.vendor = '' } })
  return {
    st,
    open(vendor) {
      if (st.vendor || !sheet.open()) return
      st.vendor = vendor
    },
    close() { st.vendor = '' },
    choose(run) {
      const vendor = st.vendor
      st.vendor = ''
      afterSheetRecord(sheetNav.nav, 'add-pick', () => run(vendor))
    },
  }
}
