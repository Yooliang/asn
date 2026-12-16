import { createPeerVerify } from '../../lib/device/peer-verify.mjs'
import { knownPeers } from '../../lib/mobile/mobile-known-peers.mjs'
import { makeFpShowApi } from '../../lib/core/tauri.mjs'

export function useNarrowPeerVerify({ isPhone, reactive, watch, core, panel, api = knownPeers, fpShowApi = makeFpShowApi(), onPageHide = fn => window.addEventListener('pagehide', fn) }) {
  if (!isPhone) return null
  const pv = createPeerVerify({
    api, fpShowApi, reactive, onPageHide,
    asnOf: node => core.asn?.[node], refreshRoster: () => core.refreshRoster(), log: (...a) => console.info(...a),
  })
  void pv.loadKnown()
  watch(() => panel()?.catKey === 'devices', on => { if (on) void pv.loadKnown() })
  watch(() => panel()?.dev ?? '', () => pv.clearOwnNote())
  return pv
}
