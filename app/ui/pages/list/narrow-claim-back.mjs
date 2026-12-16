import { bindSheetBack } from '../../lib/mobile/sheet-back.mjs'

export function bindNarrowClaimBack({ flow, sheetNav }) {
  const { watch } = Vue
  const bindOne = (record, part) => {
    const back = bindSheetBack({ record, nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => part.state.open, onBack: () => { if (part.state.open) part.hide() } })
    watch(() => part.state.open, on => { if (on) back.open() })
  }
  bindOne('claim', flow)
  bindOne('partners', flow.partners)
}
