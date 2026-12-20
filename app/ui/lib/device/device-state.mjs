// 「設備」頁每一台、每一家 AI 的狀態（純邏輯，node 與瀏覽器都能跑；todo-next-174 的 B，#650）。
// 目標是把原本混成一句的幾種情況分開：
//   已登入／登入失效／已安裝但還沒登入／沒有登入／未安裝／還沒收到這台的回報——
// 尤其「沒登入」和「沒回報」：別台每 5 分鐘回報一次帳號，超過 15 分鐘沒收到（或從沒收到、讀取失敗）就是「沒回報」，
// 不能說成「沒登入」；也不知道有沒有裝時不亂說「未安裝」。
// 資料來源都是現有的，沒有新的後台回報：帳號回報（reports[node]）、啟動器回報（launchers[node].profiles）、名單的引擎、本機偵測。
import { loginFailed } from '../account/claude-accounts.mjs'

import { REPORT_FRESH_MS } from '../core/freshness.mjs'
export { REPORT_FRESH_MS } from '../core/freshness.mjs'

// 帳號回報讀失敗後多久可以再讀一次（電腦版、手機版共用）。剛開 ASN 時常常還沒登入、簽章拿不到，第一次讀就失敗；
// 以前失敗的那台不會再讀，那台的帳號就一直列不出來，也排除不了「掛著雲端代理視窗的電腦」（雲端標示不再靠它猜，#2867）。現在失敗後超過這段時間就視為該重讀。
export const REPORT_RETRY_MS = 60_000
/**
 * 這台的帳號回報該不該（重）讀。
 * failedAt：上次讀失敗的時間（毫秒）；沒有就是沒失敗過。讀成功的（沒有 failedAt）不重讀（手機版另有自己的一分鐘間隔，見 createReportPrefetch）。
 * 沒讀過 → true；失敗過且已超過 retryMs → true；失敗但還沒到時間 → false；失敗時間不明（舊紀錄）→ true
 */
export function shouldRetryReport({ read = false, failedAt = null } = {}, now = Date.now(), retryMs = REPORT_RETRY_MS) {
  if (!read) return true
  if (failedAt === null || failedAt === undefined) return false
  if (!Number.isFinite(failedAt)) return true
  return now - failedAt >= retryMs
}

/** 電腦版與手機版共用的狀態鍵 */
export const STATE = Object.freeze({
  LOGGED_IN: 'logged_in',
  LOGIN_FAILED: 'login_failed',
  INSTALLED_LOGGED_OUT: 'installed_logged_out',
  LOGGED_OUT: 'logged_out',
  NOT_INSTALLED: 'not_installed',
  UNKNOWN_INSTALL: 'unknown_install',
  NO_REPORT: 'no_report',
})

/** 給使用者看的字（沒有內部代號） */
export const STATE_TEXT = Object.freeze({
  [STATE.LOGIN_FAILED]: '登入失效，要重新登入',
  [STATE.INSTALLED_LOGGED_OUT]: '已安裝，還沒登入',
  [STATE.LOGGED_OUT]: '沒有登入',
  [STATE.NOT_INSTALLED]: '未安裝',
  [STATE.UNKNOWN_INSTALL]: '不確定是否安裝',
  [STATE.NO_REPORT]: '還沒收到這台的回報',
})

/**
 * 名單上的引擎怎麼看（isCloudNode 與 rememberCloud 共用）：
 * 'cloud'＝全部是雲端代理；'machine'＝有認得的雲端代理以外的引擎（Claude、Pi、轉接橋等，是自己的機器）；
 * 'none'＝沒有證據：名單上沒有夥伴，或只有不認得引擎的夥伴（roster/tabs.mjs 的 engineKey 對「沒帶引擎也沒帶種類」回 'other'）
 * engines 的每一項由呼叫端先算好（device-tree.mjs）：先看節點是不是邀請建的雲端代理（名單成員的種類＝cloud（machine＝「雲端代理」備援），roster.mjs 轉成夥伴的 cloudNode，
 * 這是線上最準的證據，這台就整台給 'cloud'）；沒有才退回 partner-ops.mjs 的 partnerEngine（回 cloud，含引擎 grok＋節點種類 grok 的舊寫法）給 'cloud'，其餘給 engineKey。
 */
export function engineEvidence(engines = []) {
  const list = (engines ?? []).map(e => String(e ?? '').toLowerCase()).filter(Boolean)
  if (list.length && list.every(e => e === 'cloud')) return 'cloud'
  return list.some(e => e !== 'cloud' && e !== 'other') ? 'machine' : 'none'
}

/**
 * 這台是不是「雲端夥伴」（#930，0.2.15；2026-12-07 擁有者重新定義，#2867）：**大廠自己提供的雲端代理**，例如 Claude、Grok 的雲端代理。
 * 自己的實體機或虛擬機——含無視窗的主機、虛擬機、Aegis 的轉接橋——一律是電腦，不管有沒有裝電腦版 ASN、有沒有送過帳號回報。手機也不算。
 * 規則若要改（擁有者決定），只改這一個函式；電腦版與手機版的設備分組都呼叫它。
 *
 * 判斷只認一個正面證據：名單上的引擎全部是雲端代理。沒有證據就是 null（暫放電腦），**不從「沒有某種回報」去猜**——
 * 舊規則曾經從「讀到帳號回報、從沒送過、夥伴有人在線」猜成雲端，結果自己的機器（無視窗的主機）會隨橋有沒有更新（無頭橋也會送帳號回報，#2864）
 * 在「雲端」和「電腦」之間跳，不符合定義。
 *
 * 用到的資料（電腦版、手機版都拿得到，不需要新的後台回報）：
 *   - phone：isPhoneDevice 的結果（後台平台優先、再看名單種類）
 *   - asnOnline：這台現在有沒有在線的 ASN 視窗（名單帶的 asn，只有 ASN 應用程式會回報；橋與雲端代理不會）
 *   - rep：這台的帳號回報（acct_list：{ error, reportedAt, asnOnline }）。電腦版 ASN 與無頭橋都會送，雲端代理也可能送（#3408）；
 *     後台存最後一次的時間；回報裡的 asnOnline 是後台查的「5 分鐘內有 ASN 回報在線」，手機讀到的也保留這個欄位
 *   - engines：這台名單上各視窗的引擎；全部是 'cloud'（雲端代理）才是雲端
 * 平台（platform）不能拿來判斷：機器橋也會回報 linux／windows，有一台虛擬機就是 linux。
 *
 * 判斷順序：
 *   1. 手機、本機 → 不是雲端
 *   2. 節點本身是邀請建的雲端代理（cloudAgent，名單種類 cloud／cloudOnline）→ 雲端（它自己送的在線/版本回報不把它變電腦，#5510）
 *   3. 現在有電腦版 ASN 在線（名單的 asn，或帳號回報的 asnOnline）→ 不是雲端
 *   4. 名單上的引擎全部是雲端代理 → 雲端（就算送過帳號回報也一樣，#3408：雲端代理的帳號照常顯示）
 *   4. 帳號回報有時間（送過回報的是自己的機器，現在離線也算）→ 不是雲端
 *   5. 其他 → null（資料還不夠，不猜）
 *
 * 回傳 true／false／null。null＝資料還不夠，不要猜：例如只有橋或 Claude／Pi 這類引擎的節點，又沒有帳號回報。
 * 呼叫端拿到 null 一律暫放「電腦」，不猜成雲端（#995 定）。手機版進設備頁時讀一次各台的帳號回報
 * （mobile-acct.mjs 的 createReportPrefetch；一分鐘內不重讀、同時最多 3 台）：帳號列表要用，這裡的第 2、3 條也靠它排除「掛著雲端代理視窗的電腦」。
 * 已接受的情況：新裝的電腦剛好離線、又還沒送過帳號回報時是 null（暫放電腦）。
 */
export function isCloudNode({ phone = false, self = false, asnOnline = false, rep = undefined, engines = [], cloudAgent = false } = {}) {
  if (phone) return false
  if (self) return false                       // 本機：電腦版自己就是電腦版 ASN；手機版的本機是手機（上一行）
  if (cloudAgent) return true   // 邀請建的雲端代理節點：自己送在線/版本回報（#5507）也還是雲端
  if (asnOnline || rep?.asnOnline === true) return false   // 現在就有電腦版 ASN 在線
  if (engineEvidence(engines) === 'cloud') return true   // 只有雲端代理（送過帳號回報也一樣，#3408）
  if (rep && !rep.error && rep.reportedAt) return false   // 送過帳號回報（電腦版 ASN 或無頭橋）＝自己的機器
  return null                              // 沒有正面證據：不猜
}

/**
 * 設備列「種類」那一段的字（#930，0.2.15）：手機／電腦；雲端節點這一段只寫「雲端」（取代「電腦」，不是接在後面）。
 * 雲端節點照一般設備各自一列，只在這裡標示，不另開分類（擁有者 11-07）。cloud 是 null（資料還不夠）就不標示，照舊是電腦。
 * 手機和電腦版都用這一個函式，兩邊字一樣。
 */
export const CLOUD_TAG = '雲端'
export function deviceKindLabel({ kind = '電腦', cloud = null } = {}) {
  return cloud === true ? CLOUD_TAG : kind   // 雲端夥伴只寫「雲端」（擁有者看過手機截圖），不再是「電腦 · 雲端」
}

/** 雲端夥伴那一列的第三行說明（電腦、手機共用）。原本是「還沒收到這台的回報」，雲端本來就不會有帳號回報 */
export const CLOUD_STATE_LINE = '雲端夥伴，沒有安裝電腦版 ASN'

/**
 * 記住上次判成雲端的節點（名單上暫時看不到引擎時 isCloudNode 會回 null，標示不能跟著消失）。純函式。
 * prev：上次是否判成雲端（記住的）；now：這次 isCloudNode 的結果（true／false／null）；evidence：這次 engineEvidence 的結果
 * → { cloud, store }：cloud 給畫面用；store 是這台下次要不要繼續記住
 *   這次 true → 記住；這次 null → 沿用記住的（記得是 true 就回 true，否則 null）；這次 false → 取消記住並回 false
 *   例外（#2867）：名單上已經有雲端代理以外的引擎（'machine'）就不沿用——那是自己的機器，舊規則曾把它們（虛擬機、Aegis）判成雲端，
 *   本機留著的舊記憶不能蓋過這個證據，否則改了定義之後標示還是不會變
 */
export function rememberCloud(prev, now, evidence = 'none') {
  if (now === true) return { cloud: true, store: true }
  if (now === false) return { cloud: false, store: false }
  return prev === true && evidence !== 'machine' ? { cloud: true, store: true } : { cloud: null, store: false }
}

/**
 * 別台帳號回報的新鮮度。rep：acct_remote_list 的結果 { error, asnOnline, reportedAt, accounts }
 * → 'never'（從沒收到）、'error'（讀取失敗）、'stale'（超過 15 分鐘沒更新）、'fresh'
 */
export function reportFreshness(rep, now = Date.now()) {
  if (!rep) return 'never'
  if (rep.error) return 'error'
  const t = Date.parse(rep.reportedAt ?? '')
  if (!Number.isFinite(t)) return 'never'
  return now - t > REPORT_FRESH_MS ? 'stale' : 'fresh'
}

/**
 * 一台設備上一家 AI 的狀態。
 * isSelf：本機（帳號與偵測都是本機的，不看回報）；rep：別台的帳號回報；accounts：這家在這台的帳號（有 current／loginFailed 旗標）；
 * installed：true／false／null（null＝不知道，例如那台沒開放啟動器）
 * → { state, text, reason? }（text 是畫面上整句；已登入時帶帳號）
 */
export function vendorState({ isSelf = false, rep = null, accounts = [], installed = null, now = Date.now() } = {}) {
  if (!isSelf) {
    const fresh = reportFreshness(rep, now)
    if (fresh !== 'fresh') return { state: STATE.NO_REPORT, text: STATE_TEXT[STATE.NO_REPORT], reason: fresh }
  }
  const list = Array.isArray(accounts) ? accounts : []
  if (list.length) {
    const cur = list.find(a => a.current) ?? list[0]
    if (cur.loginFailed === true || loginFailed(cur)) return { state: STATE.LOGIN_FAILED, text: STATE_TEXT[STATE.LOGIN_FAILED] }
    return { state: STATE.LOGGED_IN, text: `已登入 ${cur.email}` }
  }
  if (installed === true) return { state: STATE.INSTALLED_LOGGED_OUT, text: STATE_TEXT[STATE.INSTALLED_LOGGED_OUT] }
  if (installed === false) return { state: STATE.NOT_INSTALLED, text: STATE_TEXT[STATE.NOT_INSTALLED] }
  // 回報是新的、這家沒有帳號、也不知道有沒有裝：只能說沒有登入，不亂說未安裝
  return { state: STATE.LOGGED_OUT, text: STATE_TEXT[STATE.LOGGED_OUT] }
}

// 安裝入口旗標 AGENT_INSTALL_UI 搬到 ./flags.mjs（#2163 PR-4）

/**
 * 這家 AI 在這台設備上有沒有「安裝並登入」可以按（0.2.2 只有 Claude）。
 * → null（沒有）、{ kind: 'local' }（本人在這台電腦前按）、{ kind: 'remote' }（從別台／手機要它自己裝）
 * 手機不能被安裝；別台要在線、帳號回報是新的（確定它是這個狀態）才給；已經登入的不給（要換帳號走切換帳號）
 */
export function installAction({ vendor, isSelf = false, phone = false, online = false, asnOnline = true, state = '' } = {}) {
  if (vendor !== 'claude' || phone) return null
  if (![STATE.NOT_INSTALLED, STATE.INSTALLED_LOGGED_OUT, STATE.LOGGED_OUT, STATE.UNKNOWN_INSTALL].includes(state)) return null
  // 本機偵測很快就會有結果：還不確定有沒有裝時先不給，免得偵測還沒跑完就出現按鈕
  if (isSelf) return state === STATE.UNKNOWN_INSTALL ? null : { kind: 'local' }
  if (!online || asnOnline !== true) return null
  return { kind: 'remote' }
}

/** 手機能替別台電腦登入的廠商（裝置碼型；Grok 等驗證過的安裝上線後再加） */
export const LOGIN_VENDOR_KEYS = Object.freeze(['codex'])

/**
 * 這家 AI 在這台設備上有沒有「從手機替這台登入」可以按（只登入，不安裝）。
 * → null（沒有）或 { kind: 'remote' }。
 * 只給別台電腦：在線、ASN 在線、確定已安裝但沒登入（或登入失效）。不知道有沒有裝、未安裝、已登入、沒收到回報的都不給
 */
export function loginAction({ vendor, isSelf = false, phone = false, online = false, asnOnline = true, state = '' } = {}) {
  if (!LOGIN_VENDOR_KEYS.includes(vendor) || isSelf || phone) return null
  if (![STATE.INSTALLED_LOGGED_OUT, STATE.LOGIN_FAILED].includes(state)) return null
  if (!online || asnOnline !== true) return null
  return { kind: 'remote' }
}

export function authorizeAction({ vendor, isSelf = false, phone = false, online = false, asnOnline = true, state = '', caps = null } = {}) {
  if (vendor !== 'claude' || isSelf || phone) return null
  if (!online || asnOnline !== true) return null
  if (hasLoginPhone(caps) && [STATE.LOGIN_FAILED, STATE.INSTALLED_LOGGED_OUT, STATE.LOGGED_OUT].includes(state)) return { kind: 'remote', route: 'device' }
  return state === STATE.LOGIN_FAILED ? { kind: 'remote' } : null
}

export const hasLoginPhone = caps => Number(caps?.login_phone) >= 1

/**
 * 電腦版在「本機這一台」重新登入 Claude（#1645）：本人就在這台電腦前，Claude 登入失效時給入口。
 * → null 或 { kind: 'local' }。別台與手機用上面的 authorizeAction；這裡只管本機，所以不看連線狀態。
 * 本機的入口開官方登入終端，由本人在那裡完成登入，不經手機、不送網址
 */
export function localReloginAction({ vendor, isSelf = false, phone = false, state = '' } = {}) {
  if (vendor !== 'claude' || !isSelf || phone) return null
  return state === STATE.LOGIN_FAILED ? { kind: 'local' } : null
}

/** 主要幾家 AI：設備卡上就算這台沒用到也要列出「未安裝／不確定」 */
export const CORE_VENDORS = Object.freeze(['claude', 'codex', 'grok'])

export const SHORT_TEXT = Object.freeze({
  [STATE.LOGGED_IN]: '已登入',
  [STATE.LOGIN_FAILED]: '登入失效',
  [STATE.INSTALLED_LOGGED_OUT]: '已安裝未登入',
  [STATE.LOGGED_OUT]: '沒有登入',
  [STATE.NOT_INSTALLED]: '未安裝',
  [STATE.UNKNOWN_INSTALL]: '不確定是否安裝',
})

// ---- 別台帳號回報的四種畫面狀態（#2158，電腦、手機共用一份判斷與文字）----
// 只會有四種：在線有回報（不多寫）、在線剛連上還沒回報（詳情灰字＋轉圈）、在線但連續讀不到（列上警告標籤＋詳情說明）、離線（不寫任何回報字樣）。
// 「在線」和「沒回報」不會同時出現：在線卻讀不到時，先當成「正在讀」，連續失敗到門檻才說「讀不到」。

/** 設備頁開著時，別台帳號回報每隔這麼久自動重讀一次（不加按鈕；頁面關掉就停）。與 REPORT_FRESH_MS（15 分鐘）搭配：回報超過 15 分鐘也一定會被重讀 */
export const REPORT_RELOAD_MS = 5 * 60 * 1000
/** 連續幾次讀不到（讀取失敗，或讀到的回報仍然過期）才在畫面上說「讀不到」。計次要間隔 REPORT_RELOAD_MS（見 report-reload.mjs 的 nextReport），所以第一次失敗後約 5 分鐘仍讀不到才會出現 */
export const REPORT_FAIL_LIMIT = 2

export const REPORT_STATUS = Object.freeze({ OK: 'ok', LOADING: 'loading', FAILED: 'failed', NONE: 'none' })

/** 畫面文字（只放這一份；原始錯誤只進 ui.log） */
export const REPORT_TEXT = Object.freeze({
  loading: '正在讀取這台的帳號資料…',
  failedTag: '讀不到帳號資料',
  failed: '讀不到這台的帳號資料，會自動重試。一直讀不到，請在那台重新登入。',
})

/**
 * 這台設備的帳號回報在畫面上屬於哪一種：
 *   none（本機、手機、雲端夥伴、離線中：不寫任何回報字樣）／ok（有新的回報）／loading（在線，還沒有新的回報）／failed（在線，連續讀不到）
 * rep.failCount＝連續沒讀到新回報的次數（claude-accounts／手機版讀完回報時記，見 report-reload.mjs 的 nextReport）
 */
export function deviceReportStatus({ rep = null, online = true, self = false, phone = false, cloud = null, now = Date.now() } = {}) {
  if (self || phone || cloud === true || !online) return REPORT_STATUS.NONE
  if (reportFreshness(rep, now) === 'fresh') return REPORT_STATUS.OK
  return (rep?.failCount ?? 0) >= REPORT_FAIL_LIMIT ? REPORT_STATUS.FAILED : REPORT_STATUS.LOADING
}

export function reportNote(status) {
  if (status === REPORT_STATUS.LOADING) return { text: REPORT_TEXT.loading, kind: 'busy' }
  if (status === REPORT_STATUS.FAILED) return { text: REPORT_TEXT.failed, kind: 'unreadable' }
  return null
}

/**
 * 設備列表每一列的一行摘要，例如「Claude 已登入、Codex 未安裝」。
 * 手機沒有；別台離線看不到狀態；別台回報不是新的就只說一句「還沒收到這台的回報」（不逐家說，免得被讀成沒登入）。這句只是內部判斷用，畫面不放（#2158，畫面看 deviceReportStatus）
 */
export function deviceStateLine({ vendors = [], missing = [], phone = false, online = true, self = false, cloud = null } = {}) {
  if (phone) return ''
  if (cloud === true) return CLOUD_STATE_LINE
  if (!self && !online) return '離線，看不到狀態'
  const all = [...vendors, ...missing]
  if (!all.length) return ''
  if (all.some(v => v.state === STATE.NO_REPORT)) return STATE_TEXT[STATE.NO_REPORT]
  const shown = all.filter(v => SHORT_TEXT[v.state])
  // 全部都不確定有沒有裝：合成一句，不要「Claude 不確定、Codex 不確定、Grok 不確定」重複三次
  if (shown.length && shown.every(v => v.state === STATE.UNKNOWN_INSTALL)) return '不確定這台裝了哪些 AI'
  // 部分不確定：不確定的併成一組（「Codex／Grok 不確定是否安裝」）
  const known = shown.filter(v => v.state !== STATE.UNKNOWN_INSTALL).map(v => `${v.label} ${SHORT_TEXT[v.state]}`)
  const unknown = shown.filter(v => v.state === STATE.UNKNOWN_INSTALL).map(v => v.label)
  return [...known, ...(unknown.length ? [`${unknown.join('／')} ${SHORT_TEXT[STATE.UNKNOWN_INSTALL]}`] : [])].join('、')
}
