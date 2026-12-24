
import { CATALOG } from '../i18n/catalog.mjs'
import { DEFAULT_LANG, currentLang } from '../i18n/lang.mjs'
import { t } from '../i18n/t.mjs'
import { splitCode, stripCode } from './err-head.mjs'

export const hasCjk = s => /[一-鿿]/.test(s)

export const errorString = e => (typeof e === 'string' ? e : e?.message || String(e))
export const msgOf = e => String(e?.message ?? e ?? '')
export const rawMessage = e => String(e?.message ?? e)

const inDefault = key => CATALOG[key][DEFAULT_LANG]
const inEnglish = () => currentLang() !== DEFAULT_LANG
const isKnown = key => Object.hasOwn(CATALOG, key) || Object.hasOwn(CATALOG, `${key}_other`)

export const errorSentence = (domains, name, params) => {
  const found = [...[domains].flat(), 'common'].map(domain => `${domain}.${name}`).find(key => isKnown(`err.${key}`))
  return found ? t(`err.${found}`, params) : ''
}

const HIDDEN_LOG_DEDUP_MS = 60000
const HIDDEN_LOG_MAX = 200
const hidden = new Map()
const logHidden = text => {
  const now = Date.now()
  if (now - (hidden.get(text) ?? -Infinity) < HIDDEN_LOG_DEDUP_MS) return
  if (hidden.size >= HIDDEN_LOG_MAX) hidden.clear()
  hidden.set(text, now)
  console.warn('[ASN]', `沒有英文的錯誤：${text}`)
}

export const uncodedText = (text, instead) => {
  if (!inEnglish() || !hasCjk(text)) return text
  logHidden(text)
  return instead && !hasCjk(instead) ? instead : t('common.failed')
}

const HTTP_CODE = /HTTP \d{3}\s+([a-z][a-z0-9_]*)/
export const backendCode = e => (typeof e?.error === 'string' ? e.error : HTTP_CODE.exec(msgOf(e))?.[1]) ?? ''

export const backendErrorText = (domains, e) => {
  const said = errorSentence(domains, backendCode(e), e?.params)
  if (said) return said
  const spoken = typeof e?.error === 'string' ? e.detail ?? e.message : ''
  return hasCjk(spoken) ? uncodedText(spoken, errorSentence(domains, 'failed')) : errorSentence(domains, 'failed')
}

export const KNOWN_PEER_FAILED_TEXT = inDefault('common.failed')

export const BAD_REQUEST_TEXT = inDefault('err.common.bad_request')
export const isBadRequest = msg => /HTTP \d+\s*bad_request/.test(String(msg ?? ''))

export const OFFLINE_TEXT = inDefault('common.offline')
export const CONNECT_FAILED = '連線失敗'
export const TIMED_OUT = '逾時'
export const isConnectFailed = msg => String(msg ?? '').includes(CONNECT_FAILED)
export const isTimeout = msg => String(msg ?? '').includes(TIMED_OUT) || /timed? ?out/i.test(String(msg ?? ''))
export const isOffline = msg => isConnectFailed(msg) || isTimeout(msg)

const splitOf = e => {
  const raw = typeof e === 'string' ? e : e?.message
  return splitCode(typeof raw === 'string' ? raw : '')
}

export const codedText = e => {
  const split = splitOf(e)
  const [domain, name] = String(e?.code ?? split.code ?? '').split(':')
  return name ? errorSentence(domain, name, e?.params ?? split.params) : ''
}

export const plainMessage = (e, fallback) => {
  const said = codedText(e)
  if (said) return said
  const split = splitOf(e)
  const instead = typeof fallback === 'string' ? fallback.trim() : ''
  return uncodedText(split.text.trim() || instead || t('common.failed'), instead)
}

/** 設備細部頁安裝 Claude Code 失敗：字串或 Error 都原文顯示（以前 agent-install.mjs 自己的 errText） */
export const agentSetupErrorText = errorString

/** 引導頁「完成」失敗：字串或 Error 都原文顯示（以前 onboard.js 自己的 String(e?.message ?? e)） */
export const onboardErrorText = e => codedText(e) || stripCode(String(e?.message ?? e))

/** 本機重新登入失敗：字串或 Error 都原文顯示（以前 relogin-flow.mjs 自己的 errText） */
export const reloginErrorText = errorString

/** 讀取用量失敗：畫面只給白話，Rust 原文不顯示（出口已寫進 ui.log）。參數留著只是跟其他白話函式同形 */
export const USAGE_FAILED_TEXT = '暫時讀不到用量，稍後再試一次。'
export const usageErrorText = _e => USAGE_FAILED_TEXT

/** 用量列「校準數字」（#2708 原名「重新計算」，#2731 改名）失敗：畫面只給白話，原文由呼叫端寫進 ui.log。找不到記錄、逾時、電腦連不上各一句，其餘通用一句 */
export const USAGE_RECALC_TEXT = Object.freeze({
  failDefault: '校準數字沒有成功，請稍後再試',
  failMissing: '找不到這位夥伴的對話記錄',
  closed: '夥伴關著，開起來才能校準',
  failTimeout: '算太久了，請稍後再試',
  failOffline: '夥伴所在的電腦現在連不上',
  failNoApi: '目前還不能校準數字',
  failNoPartner: '這位夥伴還沒準備好，暫時不能校準數字；稍後再試',   // 夥伴還沒有代號時（usage-recalc.mjs）
})

/**
 * 用量列「重新起算」（#2731）：按鈕、就地確認、成功、失敗、連不上各一句白話。原文由呼叫端寫進 ui.log，不上畫面。
 * 就地確認的「3 秒」要和 usage-since.mjs 的 SINCE_CONFIRM_MS 一致（測試會對）。含時間的句子是函式，時間由呼叫端算好傳進來。
 */
export const USAGE_SINCE_TEXT = Object.freeze({
  label: '重新起算',
  confirm: '再按一次確認',
  busy: '起算中…',
  confirmFirst: '累積會從現在重新開始算，原來的總量仍在「全部」裡；3 秒內沒按就取消',
  confirmAgain: at => `目前的起算點（${at}）會被取代；3 秒內沒按就取消`,
  done: at => `已從 ${at} 重新起算`,
  fail: '重新起算沒有成功，請稍後再試',
  offline: '現在連不上，連線後才能重新起算',
  failNoApi: '這個版本還不能重新起算，請先更新',
  failNoPartner: '這位夥伴還沒準備好，暫時不能重新起算；稍後再試',
  failNoLogin: '請先登入，才能重新起算',
  since: at => `自 ${at} 起`,
  all: '全部（含起算前）',
})
export function usageRecalcErrorText(raw) {
  const s = String(typeof raw === 'string' ? raw : raw?.message ?? raw ?? '')
  if (s.includes('可能已經關閉')) return USAGE_RECALC_TEXT.closed
  if (/ENOENT|not found|找不到|no such file/i.test(s)) return USAGE_RECALC_TEXT.failMissing
  if (isTimeout(s) || /太久/.test(s)) return USAGE_RECALC_TEXT.failTimeout
  if (/offline|unreachable|離線|連不上|not connected/i.test(s)) return USAGE_RECALC_TEXT.failOffline
  return USAGE_RECALC_TEXT.failDefault
}

/** 帳號卡各操作失敗：字串或 Error 都原文顯示（以前 claude-accounts.mjs 自己的 errText） */
export const accountsErrorText = errorString

/** 後台（Rust）回的是中文說明（不超過 max 字）就原樣顯示，其他一律換成 fallback（改名、補好設定共用這一份） */
export function plainChineseError(e, fallback = KNOWN_PEER_FAILED_TEXT, max = 120) {
  const s = String(e?.message ?? e ?? '').replace(/\s+/g, ' ').trim()
  return hasCjk(s) && s.length <= max ? s : fallback
}

/** 改名失敗：後台（Rust）回的是中文說明就原樣顯示，其他一律說白話 */
export const renameErrorText = e => codedText(e) || plainChineseError(e)

/** 終端遠端（代答、代送手機確認）失敗：字串或 Error 都原文顯示（以前 list.js 自己寫的 String(e?.message ?? e)） */
export const termRemoteErrorText = rawMessage

/** 確認、忘記失敗：只有「沒設螢幕鎖」的說明原樣顯示，其他一律說白話 */
export function knownPeerErrorText(e) {
  const s = String(e?.message ?? e ?? '')
  if (s.includes('螢幕鎖')) return s
  return KNOWN_PEER_FAILED_TEXT
}

/** 要本人登入卻沒登入、語音辨識還沒下載：認 invoke 出口拆出來的代號（#2814）。傳整個錯誤進來，不要只傳 message；中文比對只給沒帶代號的字串 */
export const isSignedOut = e => e?.code === 'auth:signed_out' || /尚未登入/.test(msgOf(e))
export const isSttMissing = e => e?.code === 'stt:not_downloaded' || /還沒下載/.test(msgOf(e))

/** 查詢代碼操作失敗：後台說「尚未登入」就請使用者先登入，其他一律說白話；原文由出口寫進 ui.log。文字表由呼叫端傳入（避免跟 quota-readers 互相引用） */
export const quotaShareErrorText = (e, text) => (isSignedOut(e) ? text.failLogin : text.failShare)
