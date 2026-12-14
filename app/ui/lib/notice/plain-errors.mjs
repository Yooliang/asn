// 錯誤轉白話的集中處（#2106 ②）。各畫面檔不再自己寫「把錯誤原文轉成給人看的一句話」，改從這裡拿。
// 純函式，不碰 DOM、不碰 Tauri。原文由 ui/lib/core/tauri.mjs 的出口寫進 log，這裡只管畫面上顯示什麼。

/** 這段字裡有沒有中文：後台或電腦端回來的字已經是中文說明，才直接給人看。畫面要判斷「是不是中文」都問這一支 */
export const hasCjk = s => /[一-鿿]/.test(s)

// 丟出來的東西取成字串。三支遇到沒有訊息的物件、空值時結果不同，各有呼叫端，不要互換
export const errorString = e => (typeof e === 'string' ? e : e?.message || String(e))   // 沒有訊息就整個轉成字
export const msgOf = e => String(e?.message ?? e ?? '')                                 // 空值給空字串
export const rawMessage = e => String(e?.message ?? e)                                  // 空值照樣轉成字

// 手機「認得的電腦」操作沒成功的通用白話
export const KNOWN_PEER_FAILED_TEXT = '操作沒有成功，請稍後再試。'

/** 後台說「送出的內容不合格」（bad_request）：重按不會好（多半是電腦或手機的 ASN 太舊）。夥伴操作、帳號切換共用這一句，要說使用者做得了的事，且不接「再按一次就會重試」 */
export const BAD_REQUEST_TEXT = '這個操作這次沒辦法送出，請把 ASN 更新到最新版再試；還是不行請告訴管理者。'
export const isBadRequest = msg => /HTTP \d+\s*bad_request/.test(String(msg ?? ''))

/** 連不上、逾時。Rust 端的字串是「<動作> 連線失敗：<英文原因鏈>」，裡面有中文也不能原樣給人看（#2721） */
export const OFFLINE_TEXT = '連不上 ASN，請檢查網路'
// 這兩個字樣跟 Rust 端 util/err_code.rs 是同一份約定（test/ui/offline-words-2814.test.mjs 守著）；畫面別處不自己寫比對
export const CONNECT_FAILED = '連線失敗'
export const TIMED_OUT = '逾時'
export const isConnectFailed = msg => String(msg ?? '').includes(CONNECT_FAILED)
export const isTimeout = msg => String(msg ?? '').includes(TIMED_OUT) || /timed? ?out/i.test(String(msg ?? ''))
export const isOffline = msg => isConnectFailed(msg) || isTimeout(msg)

/**
 * 後端設定層的錯誤開頭有固定代號，invoke 出口（ui/lib/core/tauri.mjs）已把它拆到 err.code、message 只剩白話句，所以正常情況這裡用不到；
 * 留著當保險：萬一有字串沒經過出口，給人看的文字也不會冒出代號。log 保留原文。沒有代號的字串原樣回傳
 */
export const stripCode = s => String(s ?? '').replace(/^\s*\[[a-z]+:[a-z_]+\]\s*/, '')

/**
 * 預設：沒有對照時，畫面顯示的就是錯誤原文。
 * Tauri 的 Err(String) 若沒經過 lib/core/tauri.mjs 會以「字串」拋出（e.message 是 undefined），所以字串、Error、
 * 帶 message 的物件都取得出文字；取不到（undefined、null、空字串、沒有 message 的物件）就回通用白話，絕不回空字串。
 */
export const plainMessage = (e, fallback) => {
  const raw = typeof e === 'string' ? e : e?.message
  const s = typeof raw === 'string' ? stripCode(raw).trim() : ''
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
export const renameErrorText = e => plainChineseError(e)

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
