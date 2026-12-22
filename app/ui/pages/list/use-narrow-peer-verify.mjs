import { createPeerVerify } from '../../lib/device/peer-verify.mjs'
import { bindNarrowBoxBack } from './narrow-claim-back.mjs'

export function useNarrowPeerVerify({ reactive, watch, panel, sheetNav = null, api = null }) {
  if (!api) return null
  const pv = createPeerVerify({ api, reactive, log: (...a) => console.info(...a) })
  void pv.loadKnown()
  watch(() => panel()?.catKey === 'devices', on => { if (on) void pv.loadKnown() })
  watch(() => panel()?.dev ?? '', () => pv.clearOwnNote())
  if (sheetNav) {
    const sheet = { get open() { return Boolean(pv.vp.sheet && pv.vp.cur && pv.vp.ch) } }
    bindNarrowBoxBack('peer-verify', { state: sheet, hide: pv.closePeerSheet }, sheetNav)
  }
  return pv
}
