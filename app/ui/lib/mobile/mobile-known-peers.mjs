import { t } from '../i18n/t.mjs'
import { confirmWithToken } from './mobile-confirm.mjs'
import { invoke as tauriInvoke, makeDeskKnownPeerApi, makeKnownPeerApi, store as tauriStore } from '../core/tauri.mjs'
import { KNOWN_PEER_FAILED_TEXT, knownPeerErrorText } from '../notice/plain-errors.mjs'
import { ONBOARD_STORE } from '../onboard/onboard.mjs'
import { displayDeviceName, unnamedLabelOf } from '../device/device-known.mjs'
import { renameDeviceFromPage } from '../device/device-rename.mjs'
import { NAME_MAX, TEXT as KNOWN_TEXT, clean as cleanText, forgottenNodes } from '../device/known-peers.mjs'
import { groupFp16 } from '../device/fp-show.mjs'

const clean = (s, n = 80) => cleanText(s, Infinity).trim().slice(0, n)

const noLockText = () => t('mobile_known.no_lock')

/** 名字最多 NAME_MAX 個字：定義在電腦版（known-peers.mjs），這裡匯入並照舊匯出，不再自己定義一份 */
export { NAME_MAX }

export const TEXT = {
  get rename() { return t('mobile_known.rename') },
  get renameSave() { return t('mobile_known.rename_save') },
  get renameCancel() { return t('common.cancel') },
  get renameLabel() { return t('mobile_known.rename_label') },
  get renameHint() { return t('mobile_known.rename_hint') },
  get detail() { return t('mobile_known.detail') },
  get fpLabel() { return t('known_peers.fingerprint') },
  get forgottenNote() { return KNOWN_TEXT.forgottenNote },
  get restore() { return KNOWN_TEXT.restore },
  get reaccept() { return KNOWN_TEXT.reaccept },
  get reacceptYes() { return KNOWN_TEXT.reacceptYes },
  reacceptNotice: KNOWN_TEXT.reacceptNotice,
  reacceptConfirm: KNOWN_TEXT.reacceptConfirm,
  get blockedTag() { return KNOWN_TEXT.blockedTag },
  get stripTitle() { return t('mobile_known.strip_title') },
  get stripButton() { return t('mobile_known.strip_button') },
  sheetTitle: name => t('mobile_known.sheet_title', { name }),
  get sheetBody() { return t('mobile_known.sheet_body') },
  get noneOption() { return t('mobile_known.none_option') },
  get cancel() { return t('common.cancel') },
  get wrong() { return t('mobile_known.wrong') },
  locked: n => t('mobile_known.locked', { n }),
  get lockedNow() { return t('mobile_known.locked_now') },
  get blocked() { return t('mobile_known.blocked') },
  get noneMatch() { return t('mobile_known.none_match') },
  get expired() { return t('mobile_known.expired') },
  get confirmButton() { return t('mobile_known.confirm_button') },
  fp: fp => t('mobile_known.fp', { fp }),
  get forget() { return t('known_peers.forget_yes') },
  get forgetNote() { return t('mobile_known.forget_note', { action: KNOWN_TEXT.restore }) },
  get notReady() { return t('mobile_known.not_ready') },
  get failed() { return KNOWN_PEER_FAILED_TEXT },
}

/** 和電腦版同一種寫法：名字後面接「（指紋 xxxxxxxx）」（辨認用的前 8 碼） */
export const fpSuffix = fp8 => t('known_peers.fp_suffix', { fp: fp8 })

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
    if (r === 'no_lock') throw new Error(noLockText())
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
