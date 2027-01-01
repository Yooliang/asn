import { confirmWithToken } from './mobile-confirm.mjs'
import { invoke as tauriInvoke, makeDeskKnownPeerApi, makeKnownDeviceApi, makeKnownPeerApi, store as tauriStore } from '../core/tauri.mjs'
import { KNOWN_PEER_FAILED_TEXT, knownPeerErrorText } from '../notice/plain-errors.mjs'
import { ONBOARD_STORE } from '../onboard/onboard.mjs'
import { displayDeviceName, unnamedLabelOf } from '../device/device-known.mjs'
import { renameDeviceFromPage } from '../device/device-rename.mjs'
import { NAME_MAX, TEXT as KNOWN_TEXT, clean as cleanText, errorText as deskErrorText, forgottenNodes, normalizeView } from '../device/known-peers.mjs'
import { groupFp16 } from '../device/fp-show.mjs'

const clean = (s, n = 80) => cleanText(s, Infinity).trim().slice(0, n)

export const NO_LOCK_TEXT = '這支手機沒有設定螢幕鎖，請先設定再操作'

/** 名字最多 NAME_MAX 個字：定義在電腦版（known-peers.mjs），這裡匯入並照舊匯出，不再自己定義一份 */
export { NAME_MAX }

export const TEXT = {
  rename: '改名',
  renameSave: '儲存',
  renameCancel: '取消',
  renameLabel: '這台設備的名字',
  renameHint: '所有設備都會顯示這個名字',
  detail: '詳情',
  fpLabel: '指紋',
  forgottenNote: KNOWN_TEXT.forgottenNote,
  restore: KNOWN_TEXT.restore,
  reaccept: KNOWN_TEXT.reaccept,
  reacceptYes: KNOWN_TEXT.reacceptYes,
  reacceptNotice: KNOWN_TEXT.reacceptNotice,
  reacceptConfirm: KNOWN_TEXT.reacceptConfirm,
  blockedTag: KNOWN_TEXT.blockedTag,
  stripTitle: '這台還沒確認指紋',
  stripButton: '確認指紋',
  sheetTitle: name => `確認「${name}」的指紋`,
  sheetBody: `到那台電腦的 設定 → 設備，開那台自己的「詳情」，按開「${KNOWN_TEXT.ownFpToggle}」，選出和那裡完全一樣的那一組。`,
  noneOption: '都不一樣',
  cancel: '取消',
  wrong: '選的和電腦上顯示的不一樣，這次沒有記住。10 分鐘後才能再確認。',
  locked: n => `答錯過一次，請 ${n} 分鐘後再確認。`,
  lockedNow: '答錯過一次，請稍後再確認。',
  blocked: '這台的指紋兩次對不上，可能被換過。請到設定 → 設備，開那台的「詳情」按「重新認這台」，再重新連線。',
  noneMatch: '這台電腦的金鑰可能被換過，請不要記住。要到設定 → 設備，開那台的「詳情」按「重新認這台」，才能重新確認。',
  expired: '太久沒選，請重新按「確認指紋」。',
  confirmButton: '確認',
  fp: fp => `指紋 ${fp}`,
  forget: '忘記',
  forgetNote: `只有你確定是那台重灌、換了電腦，或不想再看它時才按。忘記之後，自動認得的設備不會自動認回（要到它的設備詳情按「${KNOWN_TEXT.restore}」），其他的下次連上去會當成第一次。`,
  notReady: '還沒記住這台電腦，請等畫面出來再按一次。',
  failed: KNOWN_PEER_FAILED_TEXT,
}

/** 和電腦版同一種寫法：名字後面接「（指紋 xxxxxxxx）」（辨認用的前 8 碼） */
export const fpSuffix = fp8 => `（指紋 ${fp8}）`

/** 給人核對的完整指紋分組：和電腦版指紋卡同一支（fp-show.mjs） */
export { groupFp16 as groupFp } from '../device/fp-show.mjs'

const OPTION = /^[0-9a-f]{4}( [0-9a-f]{4}){3}$/

/** 整理名字（顯示用）：控制字元與改變文字方向的字元換成空白、去頭尾空白、最多 40 字 */
export const cleanName = s => clean(s, NAME_MAX)

/**
 * Rust 回的「開始看」資料 → 這台電腦的確認狀態。只要有節點就算（不帶指紋：沒確認的電腦，畫面不能知道它的指紋）。
 * name 是畫面上顯示用的名字（只當文字顯示）
 */
export function peerOf(started, name = '') {
  const node = typeof started?.node === 'string' ? started.node : ''
  if (!node) return null
  return { node, confirmed: started?.confirmed === true, name: clean(name) || unnamedLabelOf(node) }
}

/** 要不要顯示「還沒確認指紋」的條 */
export const needsConfirm = peer => !!peer && peer.confirmed !== true

/** 第一次見到的時間（毫秒）→ 顯示用文字；沒有或壞掉回空字串 */
export const firstSeenText = ms => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toLocaleString('zh-TW', { hour12: false }) : '')

/** Rust 回的列表 → 畫面。欄位壞掉的丟掉；指紋只有確認過的才有（沒確認的 fpShow 是空字串，不顯示） */
export function normalizeList(raw) {
  const arr = Array.isArray(raw?.peers) ? raw.peers : []
  return arr
    .filter(p => typeof p?.node === 'string' && p.node)
    .map(p => {
      const confirmed = p.confirmed === true
      const name = cleanName(p.name)
      return { node: p.node, name, label: displayDeviceName(name) || unnamedLabelOf(p.node), fpShow: confirmed && p.signed !== true ? groupFp16(p.fp) : '', confirmed, firstSeen: firstSeenText(p.first_seen_ms), firstSeenMs: Number.isFinite(p.first_seen_ms) && p.first_seen_ms > 0 ? p.first_seen_ms : 0, ...(p.blocked === true ? { blocked: true } : {}), ...(p.signed === true ? { signed: true } : {}) }
    })
}

export const errorText = knownPeerErrorText

export const asSettingsView = (peers, forgotten) => ({ peers: peers.map(p => ({ ...p, fingerprint: '', loginOk: false })), forgotten: Array.isArray(forgotten) ? forgotten : [] })

const askChallenge = async (api, peer) => {
  if (!peer?.node) return null
  let r
  try { r = await api.challenge(peer.node) } catch (e) {
    if (String(e?.message ?? e) === 'not_ready') return null
    throw e
  }
  if (r?.state === 'blocked') return { state: 'blocked' }
  if (r?.state === 'locked') return { state: 'locked', minutes: Number.isInteger(r.minutes) && r.minutes > 0 ? r.minutes : 10 }
  if (r?.state !== 'ok') return null
  const options = Array.isArray(r?.options) ? r.options : []
  if (typeof r?.id !== 'string' || !r.id || options.length !== 4 || !options.every(o => OPTION.test(String(o)))) return null
  return { state: 'ok', id: r.id, options: options.map(String), localName: typeof r.name === 'string' ? cleanName(r.name) : null }
}

const DESK_ANSWERS = Object.freeze(['done', 'cancel', 'wrong', 'none', 'expired', 'locked', 'blocked', 'not_ready'])

export function makeDeskPeerVerify(invoke = tauriInvoke) {
  const api = makeDeskKnownPeerApi(invoke)
  return Object.freeze({
    challenge: peer => askChallenge(api, peer),
    pick: async (id, index) => {
      if (!id || !Number.isInteger(index) || index < -1 || index > 3) return 'expired'
      const r = await api.answer(id, index)
      if (!DESK_ANSWERS.includes(r)) throw new Error('unexpected')
      return r
    },
  })
}

export function makeKnownPeers({ confirm = challenge => confirmWithToken(challenge), invoke = tauriInvoke, pendingStore = null } = {}) {
  const api = makeKnownPeerApi(invoke)
  const gate = async (action, node) => {
    const challenge = await api.token(action, node)
    if (typeof challenge !== 'string' || !challenge) throw new Error('no_token')
    const r = await confirm(challenge)
    if (r === 'ok') return challenge
    if (r === 'no_lock') throw new Error(NO_LOCK_TEXT)
    return null
  }
  return {
    list: async onForgotten => {
      const raw = await api.list()
      onForgotten?.(forgottenNodes(raw))
      return normalizeList(raw)
    },
    restore: async node => {
      if (!node) return 'cancel'
      const challenge = await gate('restore', node)
      if (!challenge) return 'cancel'
      await api.restore(node, challenge)
      return 'done'
    },
    challenge: peer => askChallenge(api, peer),
    pick: async (id, index, node) => {
      if (!id || !Number.isInteger(index) || index < -1 || index > 3) return 'expired'
      const r = await api.answer(id, index)
      if (r === 'wrong' || r === 'none' || r === 'expired' || r === 'locked' || r === 'blocked') return r
      if (r !== 'right') throw new Error('unexpected')
      if (!node) return 'not_ready'
      const challenge = await gate('confirm', node)
      if (!challenge) return 'cancel'
      return (await api.confirm(id, challenge)) === true ? 'done' : 'not_ready'
    },
    /** 回 'done'｜'cancel' */
    forget: async node => {
      if (!node) return 'cancel'
      const challenge = await gate('forget', node)
      if (!challenge) return 'cancel'
      await api.forget(node, challenge)
      return 'done'
    },
    rename: async (node, name) => {
      if (!node) return null
      const r = await renameDeviceFromPage(invoke, pendingStore ?? tauriStore(ONBOARD_STORE), { node, name, phone: true })
      return r && r.ok === true ? { ok: true, name: typeof r.name === 'string' ? r.name : '', changed: r.changed === true, ...(r.self_renamed === true ? { selfRenamed: true, windowName: String(r.window_name ?? '') } : {}), ...(typeof r.window_rename_failed === 'string' && r.window_rename_failed ? { windowRenameFailed: r.window_rename_failed } : {}) } : null
    },
  }
}

export const knownPeers = makeKnownPeers()

export function makeDeskKnownDevices(invoke = tauriInvoke) {
  const api = makeKnownDeviceApi(invoke)
  return Object.freeze({
    list: async () => ({ forgotten: [], ...normalizeView(await api.list()) }),
    forget: node => api.forget(node),
    restore: node => api.restore(node),
    ownFingerprint: () => api.ownFingerprint(),
    errorText: deskErrorText,
  })
}

export function makePhoneKnownDevices(peers = knownPeers) {
  return Object.freeze({
    list: async () => {
      let forgotten = []
      const rows = await peers.list(nodes => { forgotten = nodes })
      return asSettingsView(rows, forgotten)
    },
    forget: node => peers.forget(node),
    restore: node => peers.restore(node),
    ownFingerprint: async () => '',
    errorText,
  })
}

export const deskKnownDevices = makeDeskKnownDevices()
export const phoneKnownDevices = makePhoneKnownDevices()
