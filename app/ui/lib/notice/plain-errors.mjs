
export const hasCjk = s => /[一-鿿]/.test(s)

export const errorString = e => (typeof e === 'string' ? e : e?.message || String(e))
export const msgOf = e => String(e?.message ?? e ?? '')
export const rawMessage = e => String(e?.message ?? e)

export const KNOWN_PEER_FAILED_TEXT = '操作沒有成功，請稍後再試。'

export const BAD_REQUEST_TEXT = '這個操作這次沒辦法送出，請把 ASN 更新到最新版再試。'
export const isBadRequest = msg => /HTTP \d+\s*bad_request/.test(String(msg ?? ''))

export const SERVER_BUSY_TEXT = 'ASN 暫時出了問題，請稍後再試一次。'
export const OFFLINE_TEXT = '連不上 ASN，請檢查網路'
export const CONNECT_FAILED = '連線失敗'
export const TIMED_OUT = '逾時'
export const isConnectFailed = msg => String(msg ?? '').includes(CONNECT_FAILED)
export const isTimeout = msg => String(msg ?? '').includes(TIMED_OUT) || /timed? ?out/i.test(String(msg ?? ''))
export const isOffline = msg => isConnectFailed(msg) || isTimeout(msg)

const CODE_HEAD = /^\s*\[(?=[^\]]{1,80}\])([a-z][a-z0-9_]*:[a-z][a-z0-9_]*)\]/

const jsonEnd = s => {
  let depth = 0
  let quoted = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c === '\\') i++
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i + 1
  }
  return 0
}

const splitParams = s => {
  const end = s.startsWith('{') ? jsonEnd(s) : 0
  if (!end) return { text: s }
  try { return { params: JSON.parse(s.slice(0, end)), text: s.slice(end) } } catch { return { text: s } }
}

export const splitCode = s => {
  const raw = String(s ?? '')
  const head = CODE_HEAD.exec(raw)
  if (!head) return { text: raw }
  const { params, text } = splitParams(raw.slice(head[0].length))
  return { code: head[1], params, text: text.trimStart() }
}

export const stripCode = s => splitCode(s).text

const NET_JARGON = /error sending request|error trying to connect|error decoding response|operation timed out|connection (?:refused|reset|closed|aborted)|tcp connect error|dns error|client error \(|request or response body error/i
export const NET_TEXT = '連不上，請檢查網路'
export function plainNetwork(msg) {
  const s = String(msg ?? '')
  const at = s.search(NET_JARGON)
  if (at < 0) return s
  const head = s.slice(0, at).replace(/[\s：:（(]+$/, '').replace(new RegExp(`^[a-z][a-z0-9_]* (?=${CONNECT_FAILED})`), '')
  const late = isTimeout(s) ? `（${TIMED_OUT}）` : ''
  if (!head || head.startsWith(CONNECT_FAILED)) return `${CONNECT_FAILED}：${OFFLINE_TEXT}${late}`
  if (head.startsWith('連不上')) return `${head}，請檢查網路${late}`
  return `${head}：${NET_TEXT}${late}`
}
export function plainReported(raw) {
  const said = String(raw ?? '')
  const text = plainNetwork(said)
  if (text !== said) console.warn('[ASN]', `回報的失敗原文：${said}`)
  return text
}

const BARE_REPLY = /^[a-z][a-z0-9_]* HTTP (\d{3})\b[\x20-\x7e]*$/
export const plainMessage = (e, fallback) => {
  const raw = typeof e === 'string' ? e : e?.message
  const said = typeof raw === 'string' ? stripCode(raw).trim() : ''
  const bare = BARE_REPLY.exec(said)
  if (bare?.[1].startsWith('5')) return SERVER_BUSY_TEXT
  const s = bare ? '' : said
  return s || (typeof fallback === 'string' && fallback.trim()) || KNOWN_PEER_FAILED_TEXT
}

/** 設備細部頁安裝 Claude Code 失敗：字串或 Error 都原文顯示（以前 agent-install.mjs 自己的 errText） */
export const agentSetupErrorText = errorString

/** 引導頁「完成」失敗：字串或 Error 都原文顯示（以前 onboard.js 自己的 String(e?.message ?? e)） */
export const onboardErrorText = e => stripCode(String(e?.message ?? e))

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

export function plainFailText(e, fallback, max = 120) {
  const s = String(e?.message ?? e ?? '').replace(/\s+/g, ' ').trim()
  if (isOffline(s)) return `${OFFLINE_TEXT}。`
  if (hasCjk(s) && !/HTTP|[a-z]_[a-z]|^[a-z]+ 的/.test(s)) return plainChineseError(s, fallback, max)
  return /HTTP 5\d\d/.test(s) ? SERVER_BUSY_TEXT : fallback
}

export const renameErrorText = e => plainChineseError(e)

export const termRemoteErrorText = rawMessage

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
