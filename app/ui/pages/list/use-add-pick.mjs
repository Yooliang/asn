import { afterSheetRecord, bindSheetBack } from '../../lib/mobile/sheet-back.mjs'

export function useAddPick(sheetNav) {
  const { reactive } = Vue
  const st = reactive({ vendor: '' })
  let choosing = false
  const sheet = bindSheetBack({ record: 'add-pick', nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => st.vendor !== '', onBack: () => { st.vendor = '' } })
  return {
    st,
    open(vendor) {
      sheet.openSoon(() => { st.vendor = vendor }, () => !choosing && !st.vendor)
    },
    close() { st.vendor = '' },
    choose(run) {
      const vendor = st.vendor
      if (!vendor || choosing) return
      st.vendor = ''
      choosing = true
      afterSheetRecord(sheetNav.nav, 'add-pick', () => { choosing = false; run(vendor) })
    },
  }
}
