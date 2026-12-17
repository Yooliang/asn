
export const TERM_SERVER_ON_NOTE = '開著：夥伴共用同一個在背景跑的終端服務，關掉畫面或關掉 ASN，夥伴都會繼續跑。'
export const TERM_SERVER_OFF_NOTE = '關掉：新開的夥伴各自開一個終端，ASN 重開時夥伴不會繼續留著。'
export const TERM_SERVER_RESTART_NOTE = '重開 ASN 後生效。已開著的夥伴不會被搬動，也不會被關掉。'
export const KEY_PROTECTION_NOTE = {
  keyring: '這台的登入資料和設備金鑰由系統金鑰庫保護。',
  file_only: '這台沒有系統金鑰庫，登入資料只靠檔案權限保護；別台電腦也不能看這台的畫面。',
}
export const keyProtectionNote = v => KEY_PROTECTION_NOTE[v] ?? ''

export const TERM_FETCH_FETCHING_NOTE = '正在取得終端程式，請稍候。取得後就能開夥伴。'
export const TERM_FETCH_FAIL_NOTES = {
  network: '終端程式取得失敗：網路連不上或太慢，請確認網路後按重試。',
  disk: '終端程式取得失敗：磁碟空間不夠，請清出空間後按重試。',
  mismatch: '終端程式取得失敗：下載的檔案不完整或不對，請稍後按重試；一直不行的話，請改用套件管理員安裝 wezterm 後重開 ASN。',
  unsupported: '這台 Linux 還不支援自動取得終端程式，請用套件管理員安裝 wezterm 後重開 ASN。',
  unrunnable: '終端程式取得了，但在這台電腦跑不起來（可能缺少系統元件），請用套件管理員安裝 wezterm 後重開 ASN。',
  other: '終端程式取得失敗，請稍後按重試。',
}
/** 這幾類按「重試」可能有用 */
export const TERM_FETCH_RETRYABLE = ['network', 'disk', 'mismatch', 'other']
/** 缺少的系統函式庫名（後端已過濾；這裡再擋一次，不合格式就當沒有，怪字不能進畫面）：英數開頭、只含英數與 . _ + -、最長 40 字元 */
export const safeLibName = v => (typeof v === 'string' && v.length <= 40 && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(v) ? v : '')
/** 跑不起來而且知道缺哪個函式庫：點名，裝好後按重試有機會成功 */
export const termFetchMissingLibNote = lib => `終端程式取得失敗：缺少系統函式庫 ${lib}，請用套件管理員安裝後按重試。`
/** 開關底下的取得狀態：回 { text, canRetry }。開關關著、或沒事就是空字串 */
export function termFetchLine(st) {
  const none = { text: '', canRetry: false }
  if (!st || typeof st !== 'object' || st.termServer !== true) return none
  if (st.termFetch === 'fetching') return { text: TERM_FETCH_FETCHING_NOTE, canRetry: false }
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
export const TERM_FIXED_OFF_NOTE = '終端服務被系統設定關掉了，現在開不了夥伴。請拿掉那個設定後重開 ASN。'
export const TERM_FIXED_MISSING_NOTE = '還缺 WezTerm，現在開不了夥伴。請用套件管理員安裝 wezterm，再開一次夥伴。'
export function termFixedProblem(st) {
  const none = { text: '', canRetry: false }
  if (!st || typeof st !== 'object') return none
  const why = typeof st.termServerWhy === 'string' ? st.termServerWhy.trim().replace(/。$/, '') : ''
  if (!st.termServerActive) return { text: why ? `${why}。現在開不了夥伴。` : TERM_FIXED_OFF_NOTE, canRetry: false }
  if (!st.termServerMissing) return none
  const fetch = termFetchLine(st)
  return fetch.text ? fetch : { text: TERM_FIXED_MISSING_NOTE, canRetry: false }
}
export const TERM_SERVER_LOCKED_NOTE = '已由系統設定固定，這裡不能改。'
export const termServerBackgroundNote = n => (n > 0
  ? `還有 ${n} 位夥伴在背景跑，這次 ASN 沒有在管它們。要管理它們，請打開這個開關並重開 ASN。`
  : '還有夥伴在背景跑，這次 ASN 沒有在管它們。要管理它們，請打開這個開關並重開 ASN。')

export function termServerHelp(st) {
  if (!st || typeof st !== 'object') return ''
  return st.termServerLocked ? TERM_SERVER_OFF_NOTE : `${TERM_SERVER_ON_NOTE} ${TERM_SERVER_OFF_NOTE}`
}

const lockedBackgroundNote = n => (n > 0 ? `還有 ${n} 位夥伴在背景跑，這次 ASN 沒有在管它們。` : n < 0 ? '還有夥伴在背景跑，這次 ASN 沒有在管它們。' : '')

export function termServerStateLine(st) {
  if (!st || typeof st !== 'object') return ''
  if (st.termServerLocked) return [TERM_SERVER_LOCKED_NOTE, lockedBackgroundNote(st.termServerBackground)].filter(Boolean).join(' ')
  const restart = st.termServer !== st.termServerActive ? TERM_SERVER_RESTART_NOTE : ''
  const unmanaged = !st.termServer && !st.termServerActive && st.termServerBackground !== 0 && st.termServerBackground != null
  return [restart, unmanaged ? termServerBackgroundNote(st.termServerBackground) : ''].filter(Boolean).join(' ')
}

export const TERM_SERVER_WHY_HINT = '從開始選單或桌面捷徑重新開啟 ASN，通常就能回到共用的終端服務。'
export const termServerWhyLine = b => {
  const why = typeof b?.termServerWhy === 'string' ? b.termServerWhy.trim() : ''
  if (!why || b?.termServer !== true) return ''
  return why.includes('重開') ? `${why}。` : `${why}。${TERM_SERVER_WHY_HINT}`
}
