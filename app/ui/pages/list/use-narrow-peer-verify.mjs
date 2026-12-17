import { createPeerVerify } from '../../lib/device/peer-verify.mjs'
import { knownPeers } from '../../lib/mobile/mobile-known-peers.mjs'
import { bindNarrowBoxBack } from './narrow-claim-back.mjs'

export function useNarrowPeerVerify({ isPhone, reactive, watch, panel, sheetNav = null, api = knownPeers }) {
  if (!isPhone) return null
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
