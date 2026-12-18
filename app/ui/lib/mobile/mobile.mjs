import { groupItems } from '../roster/dims.mjs'
import { friendMatchesQuery, normalizeSearchQuery, pinnedRecentOrder, sortFriends } from '../chat/search.mjs'
import { withoutAsn } from '../roster/roster.mjs'
import { NOTICE_LABEL, isNoticeFriend } from '../notice/notice.mjs'
import { noticeOf } from '../photo/photo.mjs'
import { PAGE_TAB } from './mobile-fourth.mjs'
import { DEFAULT_SKIN, normalizeSkin } from '../settings/skin.mjs'
import { EMPTY_PINS, normalizePins } from '../chat/chat-pins.mjs'
import { PHONE_STT_LANGS, normalizeCfg } from '../voice/voice-prefs.mjs'
import { SWIPE_BLOCK_BASE } from '../core/swipe-pager.mjs'
import { OPEN_FAIL_TEXT, exportFailText } from './mobile-saved.mjs'

export const TABS = ['list', 'chats', 'me', 'notice']
export const TAB_LABEL = { chats: '對話', list: '夥伴', notice: NOTICE_LABEL, me: '設定' }
export const HOME_TAB = 'chats'
export const FOURTH_SLOT = 'notice'
export const tabLabel = (t, pageTitle = '') => (t === PAGE_TAB ? String(pageTitle ?? '') || NOTICE_LABEL : TAB_LABEL[t] ?? '')
export const tabList = fourth => (fourth?.page ? TABS.map(t => (t === FOURTH_SLOT ? PAGE_TAB : t)) : TABS)
export const noticeLastAt = friends => { const f = (Array.isArray(friends) ? friends : []).find(isNoticeFriend); return Number.isFinite(f?.lastAt) && f.lastAt > 0 ? f.lastAt : null }
export const isNewNotice = (prev, next) => Number.isFinite(prev) && Number.isFinite(next) && next > prev
export const tabDot = (t, { chats = 0, notice = 0, update = false } = {}) => (t === 'list' ? chats > 0 : t === 'notice' || t === PAGE_TAB ? notice > 0 : t === 'me' ? update === true : false)
export const normalizeTab = t => (TABS.includes(t) ? t : HOME_TAB)

export const PAGER_SETTLE_MS = 500
export const indicatorPos = (index, shift, width, count = TABS.length) => Math.max(0, Math.min(count - 1, index - (width > 0 ? shift / width : 0)))
export const SWIPE_BLOCK_SELECTOR = `${SWIPE_BLOCK_BASE}, .m-dv-grip`

export function rosterGroups(friends, { query = '', selfNode = '', selfName = '', nodeNames = null, deviceOrder = [], plainText = s => s, pins = null } = {}) {
  const q = normalizeSearchQuery(query)
  const cmp = pins ? pinnedRecentOrder(pins) : null
  const items = sortFriends(withoutAsn(friends).filter(f => friendMatchesQuery(f, q, plainText)), cmp)
  return groupItems(items, 'device', { selfNode, selfName, nodeNames, deviceOrder, cmp })
}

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
export const pullPhase = (h, loading = false) => (loading ? 'loading' : h >= PTR_THRESHOLD ? 'ready' : h > 0 ? 'pull' : 'idle')
export const PULL_TEXT = { idle: '', pull: '下拉重新整理', ready: '放開重新整理', loading: '更新中…' }
export const shouldRefreshOnRelease = (h, loading) => !loading && h >= PTR_THRESHOLD

export const DEFAULT_PREFS = { vibrateMsg: false, vibrateNudge: true, push: true, skin: DEFAULT_SKIN, chatPins: EMPTY_PINS, voice: normalizeVoicePrefs(null) }
export function normalizeVoicePrefs(raw) { const { tts_voice, tts_auto, stt_lang } = normalizeCfg(raw); return { tts_voice, tts_auto, stt_lang: PHONE_STT_LANGS.includes(stt_lang) ? stt_lang : 'zh' } }
export const normalizePrefs = raw => ({ vibrateMsg: raw?.vibrateMsg === true, vibrateNudge: raw?.vibrateNudge !== false, push: raw?.push !== false, skin: normalizeSkin(raw?.skin), chatPins: normalizePins(raw?.chatPins), voice: normalizeVoicePrefs(raw?.voice) })
export const NUDGE_VIBRATE_MS = 300
export const MSG_VIBRATE_MS = 60
export const vibratePhone = (bridge, ms, nav = globalThis.navigator) => { if (!ms) return; if (bridge) bridge.vibrate(ms); else nav?.vibrate?.(ms) }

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
export const CONTEXT_BANNER_MS = 10000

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

// ---------- 版本紀錄多久重讀一次（App 一直開著也要看得到 Play 上的新版與電腦的最新版號） ----------
export const UPDATE_CHECK_MS = 6 * 3600 * 1000
