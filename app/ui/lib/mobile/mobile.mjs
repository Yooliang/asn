// 手機版（ui/pages/m/m.html）的純邏輯：單欄導覽、名單分組、提示規則、安卓外殼橋。node 與瀏覽器都能跑，不碰 DOM、不碰 Tauri。
// 手機四個大分頁：夥伴、對話、設定、通知（#1429，擁有者 2026-11-13 定；原本是對話、夥伴、通知、設定）。沒有多視窗、系統匣。
import { groupItems } from '../roster/dims.mjs'
import { friendMatchesQuery, normalizeSearchQuery, pinnedRecentOrder, sortFriends } from '../chat/search.mjs'
import { isAsnWindow, withoutAsn } from '../roster/roster.mjs'
import { NOTICE_ID, NOTICE_LABEL, isMergedAway, isNoticeFriend } from '../notice/notice.mjs'
import { noticeOf } from '../photo/photo.mjs'
import { PAGE_TAB, normalizePage } from './mobile-fourth.mjs'
import { DEFAULT_SKIN, normalizeSkin } from '../settings/skin.mjs'
import { EMPTY_PINS, normalizePins } from '../chat/chat-pins.mjs'
import { normalizeCfg } from '../voice/voice-prefs.mjs'
import { subscribeTo } from '../core/subscribers.mjs'
import { OPEN_FAIL_TEXT, exportFailText, parseExportResult, parseOpenResult, parseStillThere } from './mobile-saved.mjs'

// ---------- 單欄導覽 ----------
// 狀態：{ tab: 'chats' | 'list' | 'notice' | 'me' | 'page', sheet: '' | 'ops' | …, chat: true | false }。sheet＝蓋在分頁上的一層：「⋯」選單（底部浮層）、要密碼、終端請求、群組對話框、換內頁前的確認（leave）。
// 四個固定分頁（和電腦版同樣的字、同樣的順序；#1429 起）：夥伴（list）、對話（chats）、設定（me）、通知（notice）。
// 對話分頁直接就是最後在聊的那一則（#1438，擁有者選 B，回到 0.2.17 的做法）；還沒有最後一則時顯示提示，請到「夥伴」挑一位。
// nav.chat 只在「⋯」選單等浮層開著時是 true（那幾筆記錄沿用 chatNav），一般不會再多推一層。
// 'page'＝內頁（設備與帳號、設定的某一項、使用指引、開新夥伴；見 lib/mobile/mobile-fourth.mjs）：暫時佔用第四格（通知那一格），分頁字換成內頁的標題，
// 能左右滑過去、滑回來；離開滿 3 分鐘、或這段時間有新通知進來，第四格就變回「通知」（0.2.17 的做法，#1429 改回來）。
// 每往下一層（對話清單→其他分頁、對話清單→一則對話、分頁→內頁、對話→選單）就在瀏覽記錄推一筆；系統的返回鍵＝瀏覽器上一頁，外殼（WryActivity）已接好，對話清單層再按才退到背景。
export const TABS = ['list', 'chats', 'me', 'notice']
export const TAB_LABEL = { chats: '對話', list: '夥伴', notice: NOTICE_LABEL, me: '設定' }
export const HOME_TAB = 'chats'   // 底層分頁：開 App 的第一頁，切到其他分頁推一筆記錄，切回來＝上一頁
export const FOURTH_SLOT = 'notice'   // 內頁暫時佔用的那一格（第四格）
// 分頁列上的字：前三個固定；第四格有內頁時用內頁的標題（pageTitle），沒有內頁就是「通知」
export const tabLabel = (t, pageTitle = '') => (t === PAGE_TAB ? String(pageTitle ?? '') || NOTICE_LABEL : TAB_LABEL[t] ?? '')
// 目前有哪些分頁：永遠四個（pager 的頁數、指示條、左右滑的範圍都是 4）；有內頁時第四格是內頁（PAGE_TAB），沒有就是通知
export const tabList = fourth => (fourth?.page ? TABS.map(t => (t === FOURTH_SLOT ? PAGE_TAB : t)) : TABS)
// 通知分頁的未讀紅點：通知對話有未讀就亮；對話分頁的紅點不算通知的未讀
export const noticeUnread = friends => { const f = (Array.isArray(friends) ? friends : []).find(isNoticeFriend); return Number.isInteger(f?.unread) && f.unread > 0 ? f.unread : 0 }
// 通知最新一則的時間（毫秒）：判斷「有新通知進來」用。看時間不看未讀數：名單重載時通知那一列可能先不見再出現（未讀數 0→N），那不是新通知；
// 標成已讀也不會讓時間變。沒有通知那一列回 null
export const noticeLastAt = friends => { const f = (Array.isArray(friends) ? friends : []).find(isNoticeFriend); return Number.isFinite(f?.lastAt) && f.lastAt > 0 ? f.lastAt : null }
// 前後兩次的時間：兩次都有、而且變新了，才算新通知（從沒有變成有＝名單剛載入或重載，不算）
export const isNewNotice = (prev, next) => Number.isFinite(prev) && Number.isFinite(next) && next > prev
export const chatsUnread = friends => Math.max(0, totalUnread(friends) - noticeUnread(friends))
// 聊天的未讀紅點（chats＝對話清單的未讀，chatRowsUnread 那一份，含群組）掛在「夥伴」分頁，不掛「對話」（#1429，擁有者定：對話分頁打開的是最後那一則，紅點掛那裡看不出是誰傳的）；
// 通知的紅點掛在第四格（內頁佔著第四格時照樣亮在那一格）
// 「設定」分頁（me）：Play 上有新版（update＝true，lib/update/play-update.mjs 判斷）時亮
export const tabDot = (t, { chats = 0, notice = 0, update = false } = {}) => (t === 'list' ? chats > 0 : t === 'notice' || t === PAGE_TAB ? notice > 0 : t === 'me' ? update === true : false)
// 正在看的對話（標已讀、算「看得到」用）：對話分頁就是最後那一則（#1438 改回 0.2.17：不再先列清單）；通知分頁看的是通知。chat 參數留著不用
export const viewedChatId = ({ tab, lastChat }) => (tab === 'chats' ? lastChat || '' : tab === 'notice' ? NOTICE_ID : '')
// 夥伴操作失敗能不能留在對話底部那一條：只有人正在「對話」分頁看著這位的對話才算。夥伴分頁（lastChat 在那裡也有值）、設定、通知與內頁
// 上看不到那一條，這時失敗要走結果提示，不然就是無聲失敗（從夥伴名單長按列叫出選單操作就是這種情況）
export const opFailInChatBar = (friendId, { tab, lastChat } = {}) => Boolean(friendId) && tab === HOME_TAB && friendId === viewedChatId({ tab, lastChat })
export const tabIndex = (t, tabs = TABS) => Math.max(0, (Array.isArray(tabs) ? tabs : TABS).indexOf(t))   // 當 map 的回呼用時第二個參數是索引，不是清單
export const normalizeTab = t => (TABS.includes(t) ? t : HOME_TAB)
export const initialNav = () => ({ tab: HOME_TAB, sheet: '', chat: false })
export const tabNav = t => ({ tab: normalizeTab(t), sheet: '', chat: false })
export const chatNav = () => ({ tab: 'chats', sheet: '', chat: true })   // 對話分頁裡點進某一則
export const meNav = () => tabNav('me')
export const opsNav = () => ({ tab: 'chats', sheet: 'ops', chat: true })
export const offlineNav = () => ({ tab: 'chats', sheet: 'offline', chat: true })   // 群組的「N 人離線」名單（#1460）
export const usageNav = () => ({ tab: 'chats', sheet: 'usage', chat: true })   // 用量抽屜（#2708）：系統返回鍵只關掉抽屜
export const urlsNav = () => ({ tab: 'chats', sheet: 'urls', chat: true })   // 看遠端終端時按鍵區「多個連結」的網址清單抽屜（#2737）：系統返回鍵只關掉抽屜
export const photoNav = () => ({ tab: 'chats', sheet: 'photo', chat: true })   // 對話裡看大圖（#1537）：系統返回鍵只關掉看圖
export const secretNav = () => ({ tab: 'chats', sheet: 'secret', chat: true })
export const termReqNav = () => ({ tab: 'chats', sheet: 'termreq', chat: true })
export const permReqNav = () => ({ tab: 'chats', sheet: 'permreq', chat: true })
// 內頁上的一層：page＝內頁描述（lib/mobile/mobile-fourth.mjs）。每一層一筆瀏覽記錄，返回鍵一層一層退
export const pageNav = page => ({ tab: PAGE_TAB, sheet: '', chat: false, page: normalizePage(page) })
// 瀏覽記錄裡讀回來的狀態可能是任何東西（壞資料、別的頁面留下的）：整理成合法的導覽狀態
export function normalizeNav(raw) {
  if (raw?.sheet === 'ops') return opsNav()
  if (raw?.sheet === 'offline') return offlineNav()
  if (raw?.sheet === 'photo') return photoNav()
  if (raw?.sheet === 'usage') return usageNav()
  if (raw?.sheet === 'urls') return urlsNav()
  if (raw?.sheet === 'secret') return secretNav()
  if (raw?.sheet === 'termreq') return termReqNav()
  if (raw?.sheet === 'permreq') return permReqNav()
  if (raw?.tab === PAGE_TAB) { const p = normalizePage(raw?.page); return p ? pageNav(p) : tabNav('notice') }   // 舊版第四格沒有內頁時是「通知」：落到通知分頁
  // 舊版的滿版層（設備與帳號、設定的某一項、使用指引、開新夥伴）改成內頁
  if (raw?.sheet === 'acct') return pageNav({ kind: 'acct' })
  if (raw?.sheet === 'setting') { const p = normalizePage({ kind: 'setting', cat: raw?.cat }); return p ? pageNav(p) : tabNav('me') }   // 沒這個分類退回設定分頁
  if (raw?.sheet === 'guide') return pageNav({ kind: 'guide', guide: raw?.guide })
  if (raw?.sheet === 'launch') return pageNav({ kind: 'launch', step: raw?.step })   // 開新夥伴：第 2 步（step: 2）是內頁的第二層
  if (raw?.tab === 'chats' && raw?.chat === true) return chatNav()
  return tabNav(raw?.tab)
}

// ---------- 左右滑動切換大分頁（跟手、放開吸附；對話畫面裡也能滑） ----------
export const EDGE_PX = 24, LOCK_PX = 14, SWIPE_RATIO = 2, COMMIT_FRAC = 0.22, COMMIT_VELOCITY = 0.5, EDGE_RESIST = 0.3
// 只有離螢幕左右邊緣一段距離才接手（邊緣留給安卓系統的返回手勢）
export const swipeStartOk = (x, width, edge = EDGE_PX) => x >= edge && x <= width - edge
// 這次手指動作算水平滑動（h）、垂直捲動（v），還是還看不出來（null）。水平位移要明顯大於垂直位移（SWIPE_RATIO 倍）才算 h；斜的算 v（文字選取、上下捲動不會被誤判）
export function swipeLock(dx, dy) {
  const ax = Math.abs(dx), ay = Math.abs(dy)
  if (ax < LOCK_PX && ay < LOCK_PX) return null
  if (ay >= LOCK_PX && ax < ay * SWIPE_RATIO) return 'v'
  if (ax >= LOCK_PX && ax >= ay * SWIPE_RATIO) return 'h'
  return null
}
// 跟手位移：到了最左或最右那一頁還往外拉，就打折（橡皮筋）
export function pagerShift(index, dx, count = TABS.length) {
  if ((index <= 0 && dx > 0) || (index >= count - 1 && dx < 0)) return dx * EDGE_RESIST
  return dx
}
// 滑頁轉場（mobile.css 的 .m-pager，0.28 秒）結束的保險：transitionend 沒來（被打斷、減少動態效果時沒有轉場）也在這之後拿掉 will-change（#1565）
export const PAGER_SETTLE_MS = 500
// 放開時吸附到哪一頁：拖過寬度的一定比例，或夠快（px/ms）
export function swipeTarget({ index, dx, dt, width, count = TABS.length }) {
  const v = dt > 0 ? Math.abs(dx) / dt : 0
  const far = Math.abs(dx) >= width * COMMIT_FRAC || (v >= COMMIT_VELOCITY && Math.abs(dx) >= 30)
  if (!far) return index
  return Math.max(0, Math.min(count - 1, index + (dx < 0 ? 1 : -1)))
}
// 底部指示條的位置（以分頁為單位的小數，跟著手指）
export const indicatorPos = (index, shift, width, count = TABS.length) => Math.max(0, Math.min(count - 1, index - (width > 0 ? shift / width : 0)))
// 手指按下的地方能不能開始滑：輸入框、下拉選單、可橫向捲動的工具列、放大看照片的畫面都不接手
// 訊息裡橫向可捲動的區塊（寬表格、程式碼）：手指在上面橫向滑是要捲動它，不是換頁。只在「真的寬到需要捲」時才擋，沒溢出的表格照常可換頁
export const SCROLLX_SELECTOR = '.md-tablewrap, .md-code'
export function inScrollableX(target) {
  const el = target?.closest?.(SCROLLX_SELECTOR)
  return !!el && Number(el.scrollWidth) > Number(el.clientWidth) + 1
}
// 終端畫面（看別台電腦的終端）：手指在上面橫向滑是要讓終端自己捲，不換分頁；沒有可捲內容也不換（整個區域不接手）
export const SCROLL_TERM_SELECTOR = '.term-view-screen'
export const SWIPE_BLOCK_SELECTOR = 'input, textarea, select, [contenteditable="true"], .toolbar, .photo-viewer, .picker, .m-dv-grip'

// ---------- 名單 ----------
// 單欄名單：所有設備的夥伴放在同一頁，依設備分組（本機那組在最前），有搜尋字就只留符合的。
// 組內線上在前、離線在後。回傳 [{ key, label, node, items }]
export function rosterGroups(friends, { query = '', selfNode = '', selfName = '', nodeNames = null, deviceOrder = [], plainText = s => s, pins = null } = {}) {
  const q = normalizeSearchQuery(query)
  const cmp = pins ? pinnedRecentOrder(pins) : null   // #1729：釘選在前，其餘照最新訊息時間
  const items = sortFriends(withoutAsn(friends).filter(f => friendMatchesQuery(f, q, plainText)), cmp)
  return groupItems(items, 'device', { selfNode, selfName, nodeNames, deviceOrder, cmp })
}
export const totalUnread = friends => (Array.isArray(friends) ? friends : []).filter(f => !isAsnWindow(f) && !isMergedAway(f)).reduce((n, f) => n + (Number.isInteger(f?.unread) && f.unread > 0 ? f.unread : 0), 0)   // 含「通知」對話的未讀

// ---------- 名單每列：廠商小徽章與「最後一句話」 ----------
// 廠商圖：與電腦版名單共用（vendor-icons.mjs，#308）
export { ASN_BADGE, vendorBadgeHtml } from '../roster/vendor-icons.mjs'
export const LAST_WORDS_MAX = 80
// 這位夥伴最後說的一句話：只取對方寄來的（k:'them'）；自己寄的、震動、系統提示（k:'sys'）一律跳過找前一則；
// 只有照片或檔案的信顯示「傳來了一張照片」「傳來了一個檔案」。換行與連續空白壓成一個空格，最多 LAST_WORDS_MAX 字
export function lastWords(log) {
  for (let i = (log?.length ?? 0) - 1; i >= 0; i--) {
    const m = log[i]
    if (m?.k !== 'them') continue
    const t = String(m.text ?? '').replace(/\s+/g, ' ').trim()
    if (t) return t.length > LAST_WORDS_MAX ? t.slice(0, LAST_WORDS_MAX) : t
    if (Array.isArray(m.photos) && m.photos.length) return noticeOf(m.photos)
  }
  return ''
}
// 沒有本機記錄的夥伴要向後台補一次往來：依畫面順序、每位最多一次、整個執行期最多這麼多位（不一次對所有成員打請求）
export const BACKFILL_MAX = 40, BACKFILL_GAP_MS = 600
export function backfillQueue(friendsInOrder, { lastOf, tried = new Set(), max = BACKFILL_MAX } = {}) {
  const out = []
  for (const f of friendsInOrder ?? []) {
    if (out.length + tried.size >= max) break
    if (!f?.id || tried.has(f.id) || lastOf(f.id)) continue
    out.push(f.id)
  }
  return out
}

// ---------- 名字：兩層 ----------
// 「我的名字」＝帳號層（租戶稱呼，所有設備共用，例如「擁有者」）：對話裡自己的訊息、「我」分頁頂端都用它。
// 「這台設備的名稱」＝這支手機自己的名字（就是視窗名／節點顯示名，例如「手機」）：只用在「從 手機」小標與名單上的設備群組標題。
// 帳號層的名字目前唯讀（後台「改帳號名」的動作上線後再接）。後台沒有取到、或還是建租戶時的預設稱呼「朋友」，退而用 email 的帳號部分，再沒有就「我」。
export const PLACEHOLDER_NAMES = ['朋友', '主人']
export function accountDisplayName(ownerName, email = '') {
  const n = String(ownerName ?? '').trim()
  if (n && !PLACEHOLDER_NAMES.includes(n)) return n
  const local = String(email ?? '').split('@')[0].trim()
  return local || '我'
}

// ---------- 下拉重整（名單頁） ----------
// 手指往下拉 dy 像素 → 頂端那塊的高度（有阻尼，最多 PTR_MAX）；拉過門檻放開才會更新
export const PTR_THRESHOLD = 64, PTR_MAX = 96, PTR_LOADING_H = 84
export const pullHeight = dy => (dy > 0 ? Math.min(PTR_MAX, Math.round(dy * 0.5)) : 0)
export const pullRatio = h => Math.max(0, Math.min(1, h / PTR_THRESHOLD))
// pull＝還沒到門檻（下拉重新整理）、ready＝到了（放開重新整理）、loading＝更新中
export const pullPhase = (h, loading = false) => (loading ? 'loading' : h >= PTR_THRESHOLD ? 'ready' : h > 0 ? 'pull' : 'idle')
export const PULL_TEXT = { idle: '', pull: '下拉重新整理', ready: '放開重新整理', loading: '更新中…' }
// 放開時要不要更新：只有到門檻（且沒在更新）才更新
export const shouldRefreshOnRelease = (h, loading) => !loading && h >= PTR_THRESHOLD

// ---------- 提示 ----------
export const DEFAULT_PREFS = { vibrateMsg: false, vibrateNudge: true, autoUpdate: true, push: true, skin: DEFAULT_SKIN, chatPins: EMPTY_PINS, voice: normalizeVoicePrefs(null) }
// 手機的語音設定（#2304）：欄位名與電腦的 voice.json 相同、驗證用同一支 normalizeCfg；手機只存這三項（沒有語音辨識模型），自動念預設關
export function normalizeVoicePrefs(raw) { const { tts_voice, tts_auto, stt_lang } = normalizeCfg(raw); return { tts_voice, tts_auto, stt_lang } }
export const normalizePrefs = raw => ({ vibrateMsg: raw?.vibrateMsg === true, vibrateNudge: raw?.vibrateNudge !== false, autoUpdate: raw?.autoUpdate !== false, push: raw?.push !== false, skin: normalizeSkin(raw?.skin), chatPins: normalizePins(raw?.chatPins), voice: normalizeVoicePrefs(raw?.voice) })   // skin＝外觀（lib/settings/skin.mjs）；舊存檔裡的 ghRefs（已拿掉的設定，#1776）讀到就忽略
export const NUDGE_VIBRATE_MS = 300
export const MSG_VIBRATE_MS = 60

// core 的 notify 事件 → 該怎麼提示。openId＝目前正在看的對話（沒有就是空），foreground＝App 在前景。
//   banner：頂端橫幅（不是正在看的那位、App 在前景才跳）；vibrate：震動毫秒數（0＝不震）；shake：對話畫面抖一下
// 「對方登入」類的提示不打擾手機（不跳、不震）。
export function notifyPlan(n, { openId = '', foreground = true, prefs = DEFAULT_PREFS } = {}) {
  const none = { banner: null, vibrate: 0, shake: false }
  // 上下文快滿的提醒：前景時跳橫幅（帶「換班接手」按鈕），不震動；正在看那位的對話也要提醒（那正是用量在漲的地方）
  if (n?.kind === 'context') return { banner: foreground ? { ...bannerOf(n), handover: true, ms: CONTEXT_BANNER_MS } : null, vibrate: 0, shake: false }
  if (!n || (n.kind !== 'msg' && n.kind !== 'nudge')) return none
  const id = n.friend?.id ?? ''
  const watching = foreground && openId !== '' && openId === id
  if (n.kind === 'nudge') {
    return { banner: foreground && !watching ? bannerOf(n) : null, vibrate: prefs.vibrateNudge ? NUDGE_VIBRATE_MS : 0, shake: watching }
  }
  return { banner: foreground && !watching ? bannerOf(n) : null, vibrate: prefs.vibrateMsg && !watching ? MSG_VIBRATE_MS : 0, shake: false }
}
const bannerOf = n => ({ id: n.friend.id, nick: n.friend.nick, line: String(n.line ?? ''), status: n.friend.status, hue: n.friend.hue })
export const BANNER_MS = 4000
export const CONTEXT_BANNER_MS = 10000   // 帶按鈕的橫幅多留一會兒，來得及按

// 外殼橋共用的兩個小工具：呼叫外殼的方法（沒有這個方法或丟例外都回 undefined，外殼比較舊時不能壞掉）；
// 外殼用 window[key](json字串) 把事件推進來——onEvent(fn) 掛上接收者（壞掉的 JSON 丟掉），回傳的函式只在接收者還是自己時才拿掉。
const bridgeCaller = b => (fn, ...a) => { try { return typeof b[fn] === 'function' ? b[fn](...a) : undefined } catch { return undefined } }
const bridgeEvents = (win, key) => fn => {
  const h = s => { let e = null; try { e = JSON.parse(s) } catch { return } fn(e) }
  win[key] = h
  return () => { if (win[key] === h) win[key] = null }
}

// ---------- 安卓外殼橋（MainActivity 掛上的 window.AsnAndroid；沒有就是在一般瀏覽器或測試裡） ----------
export function androidBridge(win, { log = m => console.info('[ASN]', m) } = {}) {
  const b = win?.AsnAndroid
  if (!b || typeof b.vibrate !== 'function') return null
  const call = bridgeCaller(b)
  return {
    vibrate: ms => call('vibrate', ms),
    exportFile: path => parseExportResult(call('exportFile', path), log),   // → { label, uri }（外殼回 JSON 字串）；外殼說失敗 → { error: 原因代碼 }；看不懂、外殼沒有這個方法 → null。失敗都已寫進記錄（#2751）
    exportedStillThere: uris => parseStillThere(call('exportedStillThere', JSON.stringify(uris)), log),   // 問外殼這些項目還在不在 → [{ uri, state }]；外殼太舊（沒有這個方法）、看不懂都是 null
    openDownloads: () => parseOpenResult(call('openDownloads'), log),   // → { ok: true }｜{ error: 原因代碼 }（沒有回應、看不懂也是失敗）；失敗已寫進記錄（#2751）
    relaunch: () => call('relaunch'),
    selfUpdateEnabled: () => call('selfUpdateEnabled') === true,   // 自行安裝版才有（Google Play 版是 false）
    installApk: path => String(call('installApk', path) ?? 'error'),   // ok／need_permission／error／unsupported
    call: callBridge(win, b),   // 偽通話用的語音辨識與念出（沒有就是 null，畫面不出現通話鈕）
    read: readBridge(win, b),   // 念出訊息（喇叭鈕、自動念；ReadAloud.kt，與通話各用各的語音引擎）；外殼太舊或這支手機沒有語音合成就是 null
    keepAwake: on => call('keepAwake', on === true),   // 通話中螢幕不要自己暗掉
    push: pushBridge(win, b),   // 推播（#797，FCM）：App 關著也要響；外殼沒有這些方法或沒有 Firebase 就是 null／unavailable
  }
}

// 推播的外殼橋（AsnPush.kt）：權限、向 Firebase 取權杖、刪權杖。事件由外殼用 window.__asnPushEvent(json字串) 推進來（見 mobile-push.mjs）。
// 外殼太舊（沒有這些方法）就回 null。權杖只經過事件，這裡不存、不寫 log。
function pushBridge(win, b) {
  if (typeof b.pushState !== 'function') return null
  const run = bridgeCaller(b)
  return {
    state: () => { const s = run('pushState'); return s === 'ask' || s === 'granted' || s === 'denied' ? s : 'unavailable' },
    askPermission: () => run('pushAskPermission'),
    requestToken: () => run('pushRequestToken'),
    deleteToken: () => run('pushDeleteToken'),
    onEvent: bridgeEvents(win, '__asnPushEvent'),
  }
}

// 通話的外殼橋（CallVoice.kt）：安卓內建的語音辨識與語音合成。事件由外殼用 window.__asnCallEvent(json字串) 推進來。
// 外殼太舊（沒有這些方法）就回 null。
function callBridge(win, b) {
  if (typeof b.callAvailable !== 'function') return null
  const run = bridgeCaller(b)
  return {
    available: () => run('callAvailable') === true,
    micState: () => (run('callMicState') === 'granted' ? 'granted' : 'ask'),
    requestMic: () => run('callRequestMic'),
    listen: names => run('callListen', typeof names === 'string' ? names : '[]'),   // names：名字的 JSON 陣列字串（安卓 13 以上用來偏向辨識）
    stopListen: () => run('callStopListen'),
    speak: (id, text) => run('callSpeak', String(id), String(text)),
    stopSpeak: () => run('callStopSpeak'),
    end: () => run('callEnd'),
    onEvent: bridgeEvents(win, '__asnCallEvent'),
  }
}

// 念出訊息的外殼橋（ReadAloud.kt）。事件走自己的 window.__asnReadEvent(json字串)，不跟通話、語音輸入搶同一個接收者。
// voices() 取得這支手機的語音合成聲音與語言：{ voices:[{ id, name, lang, quality, needsNet }], langs:[語言標籤] }；
// 取不到（外殼沒回應、引擎沒啟動、格式壞掉）一律回空清單並寫一行 log，不靜默失敗。
export const VOICES_WAIT_MS = 5000
function readBridge(win, b, { log = m => console.info('[ASN]', m) } = {}) {
  if (typeof b.readAvailable !== 'function') return null
  const run = bridgeCaller(b)
  if (run('readAvailable') !== true) return null
  const empty = why => { log(`念出：取不到聲音清單（${why}）`); return { voices: [], langs: [] } }
  const parse = raw => {
    let o = null
    try { o = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return null }
    if (!o || !Array.isArray(o.voices)) return null
    return { voices: o.voices.filter(v => v && typeof v.id === 'string'), langs: Array.isArray(o.langs) ? o.langs.filter(x => typeof x === 'string') : [] }
  }
  const listeners = new Set(), subscribe = subscribeTo(listeners)
  const dispatch = s => { let e = null; try { e = JSON.parse(s) } catch { return } for (const f of [...listeners]) f(e) }
  win.__asnReadEvent = dispatch
  return {
    speak: (id, text, voiceId) => run('readSpeak', String(id), String(text), String(voiceId ?? '')),
    stop: () => run('readStop'),
    onEvent: subscribe,
    voices() {
      const first = run('readVoices')
      if (first === undefined) return Promise.resolve(empty('外殼沒有回應'))
      if (first !== 'pending') { const r = parse(first); return Promise.resolve(r && r.voices.length ? r : empty(r ? '清單是空的' : '格式不對')) }
      return new Promise(resolve => {   // 引擎還在啟動：等外殼用 read-voices 事件送來
        const timer = setTimeout(() => { off(); resolve(empty('等太久')) }, VOICES_WAIT_MS)
        const off = subscribe(e => { if (e?.t !== 'read-voices') return; clearTimeout(timer); off(); const r = e.error ? null : parse(e); resolve(r && r.voices.length ? r : empty(e.error || (r ? '清單是空的' : '格式不對'))) })
      })
    },
  }
}

// 收到的檔案另存：Rust 端先存進 App 私有資料夾，外殼再複製到「下載/ASN」。回 { label（給人看的位置）, uri（外殼匯出的項目位址，可能是空字串）}；
// 使用者取消（沒有檔案）回 null；外殼匯出失敗、回報看不懂，一律丟白話錯誤（依原因挑一句，沒特別寫的用同一句；原文已由 androidBridge 寫進記錄，#2751）。
// 存檔位置怎麼記、怎麼查見 mobile-saved.mjs
export async function savePhotoOnPhone(path, bridge) {
  if (!path) return null
  const out = bridge ? bridge.exportFile(path) : null
  if (!out || out.error) throw new Error(exportFailText(out?.error))
  return out
}

// 手機的「開啟資料夾」：開的是系統的「下載」清單（不是那個檔案本身）。沒有外殼、外殼說失敗、沒有回應，一律丟白話錯誤，
// 由對話區原本的失敗出口（底部那一條）顯示；原文已由 androidBridge 寫進記錄（#2751）
export function openDownloadsOnPhone(bridge) {
  const out = bridge ? bridge.openDownloads() : null
  if (!out || out.error) throw new Error(OPEN_FAIL_TEXT)
}

// 第一次登入替這支手機建好節點後：要重新啟動才會用新身分。有外殼就請它重開；沒有就請使用者自己重開。
export function afterBind(out, bridge) {
  if (out?.state !== 'created') return { action: 'enter' }
  if (typeof out.restart_failed === 'string' && out.restart_failed.trim()) return { action: 'ask', text: out.restart_failed.trim() }
  if (bridge) return { action: 'relaunch' }
  return { action: 'ask', text: '登入完成，請關掉 ASN 再重新打開。' }
}

// ---------- 自動更新（自行安裝版；Google Play 版不啟用，畫面上根本不出現） ----------
export const UPDATE_CHECK_MS = 6 * 3600 * 1000
// 0.1.104 是最後一個自行安裝版（之後只發 Google Play）：自行安裝版每次開 App 都常駐這句，不給關（換版要先移除舊版，忘了就再也收不到更新）。
// 兩種版本簽章不同，Play 版不能直接蓋過自行安裝版，所以要先移除。Play 目前只開內部測試，沒有公開網址，不附連結。
export const SIDELOAD_LAST_TEXT = '這是最後一個自行安裝版，之後請改用 Google Play 版（先移除這個版本，再到 Play 搜尋 ASN）'
export const sideloadLastText = bridge => (bridge?.selfUpdateEnabled() === true ? SIDELOAD_LAST_TEXT : '')
// 檢查更新時官網連不上或回錯誤：不顯示原始錯誤，一律這句（官網還沒有 android.json＝404 時 Rust 端回「沒有新版」，畫面顯示「目前已是最新版」）
export const UPDATE_UNAVAILABLE = '暫時無法檢查更新'
export const UPDATE_LATEST = '目前已是最新版'
export const updateCheckErrorText = () => UPDATE_UNAVAILABLE
export const initialUpdate = () => ({ enabled: false, phase: 'idle', version: '', line: '', done: 0, total: 0, error: '', hint: '', checking: false, manual: '' })
// phase：idle（沒有新版）→ available（有新版，等按「更新」）→ downloading → failed（可重試）；下載完交給系統安裝程式
export const withAvailable = (u, found) => (found?.enabled === true && found.available === true
  ? { ...u, enabled: true, phase: 'available', version: String(found.version ?? ''), line: String(found.line ?? ''), error: '', hint: '' }
  : { ...u, enabled: found?.enabled === true, phase: u.phase === 'downloading' ? u.phase : 'idle' })
export const withProgress = (u, p) => ({ ...u, phase: 'downloading', done: Number(p?.done) || 0, total: Number(p?.total) || 0 })
export const withFailure = (u, msg) => ({ ...u, phase: 'failed', error: String(msg ?? '更新失敗') })
export const progressText = (done, total) => (total > 0 ? `下載中 ${Math.min(100, Math.floor((done / total) * 100))}%` : '下載中…')
export const bannerText = u => (u.phase === 'available' ? `有新版本 ${u.version}${u.line ? `：${u.line}` : ''}` : u.phase === 'downloading' ? progressText(u.done, u.total) : u.phase === 'failed' ? `更新失敗：${u.error}` : '')
export const buttonLabel = u => (u.phase === 'failed' ? '重試' : '更新')
// 交給系統安裝程式的結果 → 給人看的提示（ok 時系統會接手，畫面不用多說）
export function installOutcome(result) {
  switch (result) {
    case 'ok': return { ok: true, hint: '' }
    case 'need_permission': return { ok: false, hint: '請在接下來的畫面允許 ASN 安裝應用程式，回來後再按一次「更新」。' }
    case 'unsupported': return { ok: false, hint: '這個版本不提供自動更新。' }
    default: return { ok: false, hint: '沒辦法叫出安裝畫面，請再試一次。' }
  }
}
// 該不該自動檢查：這個版本有更新功能、使用者沒關、不在下載中
export const shouldAutoCheck = (u, prefs) => u.enabled && prefs.autoUpdate !== false && u.phase !== 'downloading'
