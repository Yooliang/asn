import { bindSheetBack, createSheetHold } from '../../lib/mobile/sheet-back.mjs'

export function bindNarrowBoxBack(record, part, sheetNav) {
  const { watch } = Vue
  const keep = () => {
    if (!part.state.open || back.open()) return
    if (sheetNav.gate.busy()) void sheetNav.gate.whenSettled().then(keep)
    else console.info('[ASN] 窄版框還開著，返回記錄補不回去', record, sheetNav.nav.sheet)
  }
  const back = bindSheetBack({ record, nav: sheetNav.nav, push: sheetNav.push, gate: sheetNav.gate, isOpen: () => part.state.open, onBack: () => { if (!part.state.open) return; part.hide(); keep() } })
  watch(() => part.state.open, on => { if (on) back.open() }, { immediate: true })
}

export function bindNarrowClaimBack({ flow, sheetNav }) {
  bindNarrowBoxBack('claim', flow, sheetNav)
  bindNarrowBoxBack('partners', flow.partners, sheetNav)
}

export function bindNarrowGroupBack({ flow, sheetNav }) {
  bindNarrowBoxBack('group', { state: { get open() { return flow.state.view !== '' } }, hide: () => flow.close() }, sheetNav)
}

function createBoxHold(record, sheetNav) {
  const box = Vue.reactive({ open: false })
  let close = null
  bindNarrowBoxBack(record, { state: box, hide: () => { if (close?.()) { close = null; box.open = false } } }, sheetNav)
  return fn => { close = fn; box.open = true; return () => { if (close !== fn) return; close = null; box.open = false } }
}

export function bindTaskMgrBack({ taskMgr, sheetNav }) {
  bindNarrowBoxBack('tm-confirm', { state: { get open() { return Boolean(taskMgr.state.confirm) } }, hide: () => taskMgr.cancel() }, sheetNav)
  return { takeover: createBoxHold('takeover', sheetNav), partnerOp: createBoxHold('head-partner-op', sheetNav), modelPick: createBoxHold('head-model-pick', sheetNav), partnerNote: createBoxHold('head-partner-note', sheetNav), forget: createSheetHold({ record: 'forget-device', ...sheetNav }) }
}
