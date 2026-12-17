// 手機版（ui/pages/m/m.html）的純邏輯：單欄導覽、名單分組、提示規則、安卓外殼橋。node 與瀏覽器都能跑，不碰 DOM、不碰 Tauri。
// 手機四個大分頁：夥伴、對話、設定、通知（#1429，擁有者 2026-11-13 定；原本是對話、夥伴、通知、設定）。沒有多視窗、系統匣。
import { groupItems } from '../roster/dims.mjs'
import { friendMatchesQuery, normalizeSearchQuery, pinnedRecentOrder, sortFriends } from '../chat/search.mjs'
import { withoutAsn } from '../roster/roster.mjs'
import { NOTICE_LABEL, isNoticeFriend } from '../notice/notice.mjs'
import { noticeOf } from '../photo/photo.mjs'
import { PAGE_TAB, normalizePage } from './mobile-fourth.mjs'
import { DEFAULT_SKIN, normalizeSkin } from '../settings/skin.mjs'
import { totalUnread } from '../settings/prefs.mjs'
import { EMPTY_PINS, normalizePins } from '../chat/chat-pins.mjs'
import { PHONE_STT_LANGS, normalizeCfg } from '../voice/voice-prefs.mjs'
import { onShellEvent } from './shell-events.mjs'
import { SWIPE_BLOCK_BASE } from '../core/swipe-pager.mjs'
import { OPEN_FAIL_TEXT, exportFailText, parseExportResult, parseOpenResult, parseStillThere } from './mobile-saved.mjs'

export const TABS = ['list', 'chats', 'me', 'notice']
export const TAB_LABEL = { chats: '對話', list: '夥伴', notice: NOTICE_LABEL, me: '設定' }
export const HOME_TAB = 'chats'
export const FOURTH_SLOT = 'notice'
export const tabLabel = (t, pageTitle = '') => (t === PAGE_TAB ? String(pageTitle ?? '') || NOTICE_LABEL : TAB_LABEL[t] ?? '')
export const tabList = fourth => (fourth?.page ? TABS.map(t => (t === FOURTH_SLOT ? PAGE_TAB : t)) : TABS)
export const noticeUnread = friends => { const f = (Array.isArray(friends) ? friends : []).find(isNoticeFriend); return Number.isInteger(f?.unread) && f.unread > 0 ? f.unread : 0 }
export const noticeLastAt = friends => { const f = (Array.isArray(friends) ? friends : []).find(isNoticeFriend); return Number.isFinite(f?.lastAt) && f.lastAt > 0 ? f.lastAt : null }
export const isNewNotice = (prev, next) => Number.isFinite(prev) && Number.isFinite(next) && next > prev
export const chatsUnread = friends => Math.max(0, totalUnread(friends) - noticeUnread(friends))
export const tabDot = (t, { chats = 0, notice = 0, update = false } = {}) => (t === 'list' ? chats > 0 : t === 'notice' || t === PAGE_TAB ? notice > 0 : t === 'me' ? update === true : false)
export const tabIndex = (t, tabs = TABS) => Math.max(0, (Array.isArray(tabs) ? tabs : TABS).indexOf(t))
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
// 手勢本體（數字、起手判斷、鎖定、跟手、吸附）在共用的 lib/core/swipe-pager.mjs（#3248，電腦窄版也用它）；這裡只留手機自己的：指示條、轉場保險、多擋的把手。
// 滑頁轉場（mobile.css 的 .m-pager，0.28 秒）結束的保險：transitionend 沒來（被打斷、減少動態效果時沒有轉場）也在這之後拿掉 will-change（#1565）
export const PAGER_SETTLE_MS = 500
// 底部指示條的位置（以分頁為單位的小數，跟著手指）
export const indicatorPos = (index, shift, width, count = TABS.length) => Math.max(0, Math.min(count - 1, index - (width > 0 ? shift / width : 0)))
// 一律不接手的元素：兩邊共同的（輸入框、下拉選單、工具列、放大看照片的畫面…）加上手機設備頁拖排序的把手
export const SWIPE_BLOCK_SELECTOR = `${SWIPE_BLOCK_BASE}, .m-dv-grip`

// ---------- 名單 ----------
// 單欄名單：所有設備的夥伴放在同一頁，依設備分組（本機那組在最前），有搜尋字就只留符合的。
// 組內線上在前、離線在後。回傳 [{ key, label, node, items }]
export function rosterGroups(friends, { query = '', selfNode = '', selfName = '', nodeNames = null, deviceOrder = [], plainText = s => s, pins = null } = {}) {
  const q = normalizeSearchQuery(query)
  const cmp = pins ? pinnedRecentOrder(pins) : null   // #1729：釘選在前，其餘照最新訊息時間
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
export const CONTEXT_BANNER_MS = 10000   // 帶按鈕的橫幅多留一會兒，來得及按

// 外殼橋共用的小工具：呼叫外殼的方法（沒有這個方法或丟例外都回 undefined，外殼比較舊時不能壞掉）。
const bridgeCaller = b => (fn, ...a) => { try { return typeof b[fn] === 'function' ? b[fn](...a) : undefined } catch { return undefined } }
const shellEvents = (win, name, log) => fn => onShellEvent(win, name, fn) ?? (log(`外殼事件 ${name} 沒有接上事件中心，收不到`), () => {})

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
    call: callBridge(win, b, log),   // 偽通話用的語音辨識與念出（沒有就是 null，畫面不出現通話鈕）
    read: readBridge(win, b, { log }),   // 念出訊息（喇叭鈕、自動念；ReadAloud.kt，與通話各用各的語音引擎）；外殼太舊或這支手機沒有語音合成就是 null
    keepAwake: on => call('keepAwake', on === true),   // 通話中螢幕不要自己暗掉
    push: pushBridge(win, b, log),   // 推播（#797，FCM）：App 關著也要響；外殼沒有這些方法或沒有 Firebase 就是 null／unavailable
  }
}

// 推播的外殼橋（AsnPush.kt）：權限、向 Firebase 取權杖、刪權杖。事件走外殼事件入口 shell-events.mjs 的 shell:push（見 mobile-push.mjs）。
// 外殼太舊（沒有這些方法）就回 null。權杖只經過事件，這裡不存、不寫 log。
function pushBridge(win, b, log) {
  if (typeof b.pushState !== 'function') return null
  const run = bridgeCaller(b)
  return {
    state: () => { const s = run('pushState'); return s === 'ask' || s === 'granted' || s === 'denied' ? s : 'unavailable' },
    askPermission: () => run('pushAskPermission'),
    requestToken: () => run('pushRequestToken'),
    deleteToken: () => run('pushDeleteToken'),
    onEvent: shellEvents(win, 'shell:push', log),
  }
}

// 通話的外殼橋（CallVoice.kt）：安卓內建的語音辨識與語音合成。事件走外殼事件入口的 shell:call，通話與語音輸入可以同時訂閱。
// 外殼太舊（沒有這些方法）就回 null。
function callBridge(win, b, log) {
  if (typeof b.callAvailable !== 'function') return null
  const run = bridgeCaller(b)
  return {
    available: () => run('callAvailable') === true,
    micState: () => (typeof b.callMicState !== 'function' ? 'unknown' : run('callMicState') === 'granted' ? 'granted' : 'ask'),
    requestMic: () => run('callRequestMic'),
    openMicSettings: () => typeof b.callOpenMicSettings === 'function' && run('callOpenMicSettings') === true,
    listen: (names, continuous, lang) => {
      const list = typeof names === 'string' ? names : '[]'
      const tag = lang === 'en-US' ? 'en-US' : 'zh-TW'
      if (continuous === true && typeof b.callListenSegmentedLang === 'function') return run('callListenSegmentedLang', list, tag)
      if (continuous !== true && typeof b.callListenLang === 'function') return run('callListenLang', list, tag)
      if (tag !== 'zh-TW') log('外殼太舊，語音輸入語言只能用中文（台灣）')
      return continuous === true && typeof b.callListenSegmented === 'function' ? run('callListenSegmented', list) : run('callListen', list)
    },
    stopListen: () => run('callStopListen'),
    speak: (id, text) => run('callSpeak', String(id), String(text)),
    stopSpeak: () => run('callStopSpeak'),
    end: () => run('callEnd'),
    onEvent: shellEvents(win, 'shell:call', log),
  }
}

export function shellShareText(win, { log = m => console.info('[ASN]', m) } = {}) {
  const b = win?.AsnAndroid
  if (typeof b?.shareText !== 'function') return null
  return async text => {
    let out = null
    try { out = JSON.parse(b.shareText(String(text))) } catch (e) { log(`外殼分享文字出錯或回報看不懂：${e?.message ?? e}`) }
    if (out?.ok === true) return
    log(`外殼分享文字失敗：${out?.error ?? '沒有回報'} ${out?.detail ?? ''}`)
    throw new Error('share_failed')
  }
}

export const VOICES_WAIT_MS = 5000
function readBridge(win, b, { log = m => console.info('[ASN]', m) } = {}) {
  if (typeof b.readAvailable !== 'function') return null
  const run = bridgeCaller(b)
  if (run('readAvailable') !== true) return null
  const empty = (why, failed = true) => { log(`念出：取不到聲音清單（${why}）`); return failed ? { voices: [], langs: [], error: why } : { voices: [], langs: [] } }
  const parse = raw => {
    let o = null
    try { o = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return null }
    if (!o || !Array.isArray(o.voices)) return o?.error ? { voices: [], langs: [], error: String(o.error) } : null
    return { voices: o.voices.filter(v => v && typeof v.id === 'string'), langs: Array.isArray(o.langs) ? o.langs.filter(x => typeof x === 'string') : [], ...(o.error ? { error: String(o.error) } : {}) }
  }
  const subscribe = shellEvents(win, 'shell:read', log)
  return {
    speak: (id, text, voiceId) => run('readSpeak', String(id), String(text), String(voiceId ?? '')),
    stop: () => run('readStop'),
    onEvent: subscribe,
    voices() {
      const first = run('readVoices')
      if (first === undefined) return Promise.resolve(empty('外殼沒有回應'))
      if (first !== 'pending') { const r = parse(first); return Promise.resolve(r && r.voices.length ? r : r?.error ? empty(r.error) : empty(r ? '清單是空的' : '格式不對', !r)) }
      return new Promise(resolve => {
        const timer = setTimeout(() => { off(); resolve(empty('等太久')) }, VOICES_WAIT_MS)
        const off = subscribe(e => { if (e?.t !== 'read-voices') return; clearTimeout(timer); off(); const r = e.error ? null : parse(e); resolve(r && r.voices.length ? r : empty(e.error || r?.error || (r ? '清單是空的' : '格式不對'), !!(e.error || r?.error || !r))) })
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

// ---------- 版本紀錄多久重讀一次（App 一直開著也要看得到 Play 上的新版與電腦的最新版號） ----------
export const UPDATE_CHECK_MS = 6 * 3600 * 1000
