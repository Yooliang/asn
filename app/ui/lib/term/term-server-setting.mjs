import { t } from '../i18n/t.mjs'
export const TERM_SERVER_NOTE = {
  get on() { return t('term_server.on') },
  get off() { return t('term_server.off') },
  get restart() { return t('term_server.restart') },
  get fetching() { return t('term_server.fetching') },
  get fixed_off() { return t('term_server.fixed_off') },
  get fixed_missing() { return t('term_server.fixed_missing') },
  get locked() { return t('term_server.locked') },
  get why_hint() { return t('term_server.why_hint') },
}
export const KEY_PROTECTION_NOTE = {
  get keyring() { return t('key_protection.keyring') },
  get file_only() { return t('key_protection.file_only') },
}
export const keyProtectionNote = v => KEY_PROTECTION_NOTE[v] ?? ''

export const TERM_FETCH_FAIL_NOTES = {
  get network() { return t('term_server.fetch_network') },
  get disk() { return t('term_server.fetch_disk') },
  get mismatch() { return t('term_server.fetch_mismatch') },
  get unsupported() { return t('term_server.fetch_unsupported') },
  get unrunnable() { return t('term_server.fetch_unrunnable') },
  get other() { return t('term_server.fetch_failed') },
}
/** 這幾類按「重試」可能有用 */
export const TERM_FETCH_RETRYABLE = ['network', 'disk', 'mismatch', 'other']
/** 缺少的系統函式庫名（後端已過濾；這裡再擋一次，不合格式就當沒有，怪字不能進畫面）：英數開頭、只含英數與 . _ + -、最長 40 字元 */
export const safeLibName = v => (typeof v === 'string' && v.length <= 40 && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(v) ? v : '')
/** 跑不起來而且知道缺哪個函式庫：點名，裝好後按重試有機會成功 */
export const termFetchMissingLibNote = lib => t('term_server.missing_lib', { lib })
/** 開關底下的取得狀態：回 { text, canRetry }。開關關著、或沒事就是空字串 */
export function termFetchLine(st) {
  const none = { text: '', canRetry: false }
  if (!st || typeof st !== 'object' || st.termServer !== true) return none
  if (st.termFetch === 'fetching') return { text: TERM_SERVER_NOTE.fetching, canRetry: false }
  if (st.termFetch === 'failed') {
    const kind = Object.hasOwn(TERM_FETCH_FAIL_NOTES, st.termFetchKind) ? st.termFetchKind : 'other'
    const lib = kind === 'unrunnable' ? safeLibName(st.termFetchDetail) : ''
    if (lib) return { text: termFetchMissingLibNote(lib), canRetry: true }
    return { text: TERM_FETCH_FAIL_NOTES[kind], canRetry: TERM_FETCH_RETRYABLE.includes(kind) }
  }
  return none
}

export const TERM_SERVER_MISSING_NOTE = '要讓夥伴共用同一個在背景跑的終端服務，請先用套件管理員安裝 wezterm（例如 sudo apt install wezterm），再重開 ASN。'
export const TERM_FIXED_NOTE = '夥伴開在 ASN 終端裡'
export function termFixedProblem(st) {
  const none = { text: '', canRetry: false }
  if (!st || typeof st !== 'object') return none
  const why = typeof st.termServerWhy === 'string' ? st.termServerWhy.trim().replace(/。$/, '') : ''
  if (!st.termServerActive) return { text: why ? t('term_server.cannot_open', { why }) : TERM_SERVER_NOTE.fixed_off, canRetry: false }
  if (!st.termServerMissing) return none
  const fetch = termFetchLine(st)
  return fetch.text ? fetch : { text: TERM_SERVER_NOTE.fixed_missing, canRetry: false }
}
export const termServerBackgroundNote = n => (n > 0
  ? t('term_server.background_manage', { count: n })
  : t('term_server.background_manage_some'))

export function termServerHelp(st) {
  if (!st || typeof st !== 'object') return ''
  return st.termServerLocked ? TERM_SERVER_NOTE.off : `${TERM_SERVER_NOTE.on} ${TERM_SERVER_NOTE.off}`
}

const lockedBackgroundNote = n => (n > 0 ? t('term_server.background', { count: n }) : n < 0 ? t('term_server.background_some') : '')

export function termServerStateLine(st) {
  if (!st || typeof st !== 'object') return ''
  if (st.termServerLocked) return [TERM_SERVER_NOTE.locked, lockedBackgroundNote(st.termServerBackground)].filter(Boolean).join(' ')
  const restart = st.termServer !== st.termServerActive ? TERM_SERVER_NOTE.restart : ''
  const unmanaged = !st.termServer && !st.termServerActive && st.termServerBackground !== 0 && st.termServerBackground != null
  return [restart, unmanaged ? termServerBackgroundNote(st.termServerBackground) : ''].filter(Boolean).join(' ')
}

export const termServerWhyLine = b => {
  const why = typeof b?.termServerWhy === 'string' ? b.termServerWhy.trim() : ''
  if (!why || b?.termServer !== true) return ''
  return why.includes('重開') ? t('term_server.why', { why }) : t('term_server.why_with_hint', { why, hint: TERM_SERVER_NOTE.why_hint })
}
