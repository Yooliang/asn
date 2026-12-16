import { bindSheetBack } from '../../lib/mobile/sheet-back.mjs'

export function bindNarrowClaimBack({ flow, sheetNav }) {
  const { watch } = Vue
  const bindOne = (record, part) => {
    const keep = () => {
      if (!part.state.open || back.open()) return
      if (sheetNav.gate.busy()) void sheetNav.gate.whenSettled().then(keep)
      else console.info('[ASN] 窄版框還開著，返回記錄補不回去', record, sheetNav.nav.sheet)
    }
    const back = bindSheetBack({ record, nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => part.state.open, onBack: () => { if (!part.state.open) return; part.hide(); keep() } })
    watch(() => part.state.open, on => { if (on) back.open() })
  }
  bindOne('claim', flow)
  bindOne('partners', flow.partners)
}
