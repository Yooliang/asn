// 手機看別台電腦夥伴的終端（PR④），以及在下方輸入框打字（#1378）。手機畫面**只能用這一份**，
// 不能直接用電腦版 lib/core/tauri.mjs 的 remoteViewApi／remoteInputApi：
// 守門測試鎖住 m.js、m.html、其他 mobile*.mjs 不准引用 remoteViewApi、remoteInputApi。
import { t } from '../i18n/t.mjs'
import { invoke as tauriInvoke, makeKnownPeerApi, makeRemoteStartApi, remoteInputApi, remoteViewApi } from '../core/tauri.mjs'
import { noLockText, confirmWithToken } from './mobile-confirm.mjs'
import { normalizeList } from './mobile-known-peers.mjs'

/** 本人取消確認 */
export const CANCELLED = 'cancel'

const cancelled = () => Object.assign(new Error(''), { code: CANCELLED })
const noLock = () => Object.assign(new Error(noLockText()), { code: 'no_lock' })
const wantedOf = opts => () => typeof opts?.wanted !== 'function' || opts.wanted()

export function makeMobileRemoteViewApi({ confirm = challenge => confirmWithToken(challenge), invoke = tauriInvoke } = {}) {
  const api = makeRemoteStartApi(invoke), peersApi = makeKnownPeerApi(invoke)
  return {
    available: node => api.available(node),
    start: async (toNode, partner, machine, opts = {}) => {
      const wanted = wantedOf(opts)
      const granted = await api.granted(toNode, partner)
      if (!wanted()) throw cancelled()
      if (granted === true) return api.start(toNode, partner, machine)
      const challenge = await peersApi.token('screen', toNode)
      if (!wanted() || typeof challenge !== 'string' || !challenge) throw cancelled()
      const r = await confirm(challenge)
      if (!wanted()) throw cancelled()
      if (r === 'ok') return api.startView(toNode, partner, machine, challenge)
      if (r === 'no_lock') throw noLock()
      throw cancelled()
    },
    revoke: () => api.revoke(),
    pause: remoteViewApi.pause,
    stop: remoteViewApi.stop,
  }
}

export const mobileRemoteViewApi = makeMobileRemoteViewApi()

/** 那台電腦的指紋還沒在這支手機確認過：和 Rust（view_d.rs 的 INPUT_NEEDS_CONFIRM）同一句（測試鎖住） */
export const inputNeedsConfirmText = () => t('remote_view.confirm_first')

export function makeMobileRemoteInputApi({ confirm = challenge => confirmWithToken(challenge), invoke = tauriInvoke, send = remoteInputApi.send } = {}) {
  const api = makeRemoteStartApi(invoke), peersApi = makeKnownPeerApi(invoke)   // 同上：走出口、invoke 可注入
  return {
    start: async (toNode, partner, machine, opts = {}) => {
      const wanted = wantedOf(opts)
      let peers = null
      try { peers = normalizeList(await peersApi.list()) } catch (e) { console.info('[ASN] 認得的電腦讀不到', String(e?.message ?? e)) }
      if (peers && !peers.some(p => p.node === toNode && p.confirmed)) throw Object.assign(new Error(inputNeedsConfirmText()), { code: 'need_confirm' })
      if (!wanted()) throw cancelled()
      const granted = await api.granted(toNode, partner)
      if (!wanted()) throw cancelled()
      if (granted === true) return api.startInput(toNode, partner, machine)
      const challenge = await peersApi.token('input', toNode)
      if (typeof challenge !== 'string' || !challenge) throw cancelled()
      const r = await confirm(challenge)
      if (!wanted()) throw cancelled()
      if (r === 'ok') return api.startInput(toNode, partner, machine, challenge)
      if (r === 'no_lock') throw noLock()
      throw cancelled()
    },
    send,
    pause: remoteInputApi.pause,
    stop: remoteInputApi.stop,
  }
}

export const mobileRemoteInputApi = makeMobileRemoteInputApi()
