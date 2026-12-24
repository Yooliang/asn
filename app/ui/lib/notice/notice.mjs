import { t } from '../i18n/t.mjs'
import { LEGACY_UNNAMED } from '../device/device-known.mjs'
import { findNumberedOptions, isRuleRow } from '../term/term-keys.mjs'
import { friendId, isPartnerId } from '../partner-id.mjs'
import { noticeBody } from './notice-text.mjs'
// 系統通知的共用判斷（#848，電腦與手機共用；Rust 橋與後台有各自一份同規則的實作，改動要一起改）。
// 純函式，node 與瀏覽器都能跑。

export const NOTICE_SENDER = 'ASN 通知'          // 後台與橋寄系統通知的固定寄件人
export const NOTICE_LABEL = '通知'               // 名單與對話標題上顯示的名字
export const NOTICE_KIND_PREFIX = 'notice:'      // 信件類別 kind 的前綴
export const LEGACY_NOTICE_SUFFIX = '收發室'      // 舊版寄件名結尾（「○○收發室」「<節點>-收發室」）

// 舊寄件名的相容截止時間（毫秒，或可被 Date.parse 的 ISO 字串）。
// 之後會設成 PR-C（後台改用新寄件人與 kind）上線的日期：created_at 在這個時間以後、又沒有 notice 類別的信，
// 就算寄件名叫「ASN 通知」或結尾是「收發室」也不當系統通知（這兩種寄件名是保留給系統通知的）。
// null＝還沒決定日期，舊寄件名規則對所有信都有效（和目前行為一致）。
export const LEGACY_NOTICE_UNTIL = null

const cutoffMs = until => {
  if (until == null) return null
  const n = typeof until === 'number' ? until : Date.parse(until)
  return Number.isFinite(n) ? n : null
}

// 舊規則（寄件名／內文標記）對這封信是否仍有效：沒設截止＝一律有效；設了就要有 created_at 且早於截止
export function legacyApplies(mail, until = LEGACY_NOTICE_UNTIL) {
  const cut = cutoffMs(until)
  if (cut == null) return true
  const t = Date.parse(mail?.created_at)
  return Number.isFinite(t) && t < cut
}

export const isNoticeKind = kind => typeof kind === 'string' && kind.startsWith(NOTICE_KIND_PREFIX)
// 寄件名保留字檢查用的正規化（和後台、Rust 端同一套；共用案例在 supabase/functions/_shared/reserved_sender_cases.json）：
// NFKD → 去掉控制／格式／空白／組合記號／標點／符號 → 轉小寫 → 長得像的外國字母與日文、簡體字形對照 → NFKC
const IGNORED = /[\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\p{M}\p{P}\p{S}\s]/gu
const FOLD_MAP = { 'а': 'a', 'ɑ': 'a', 'α': 'a', 'ᴀ': 'a', 'ѕ': 's', 'ꜱ': 's', 'ν': 'n', 'ո': 'n', 'ɴ': 'n', 'ᴎ': 'n', '发': '發', '発': '發', '収': '收' }
export const foldName = name => Array.from(String(name ?? '').normalize('NFKD').replace(IGNORED, '').toLowerCase(), c => FOLD_MAP[c] ?? c).join('').normalize('NFKC')
// 是不是保留給系統通知的寄件名：正規化後等於「asn通知」或結尾是「收發室」
export const isLegacyNoticeName = name => {
  const s = foldName(name)
  return s === foldName(NOTICE_SENDER) || s.endsWith(LEGACY_NOTICE_SUFFIX)
}

// 寄件節點是不是同一個帳號的：呼叫端明說就用呼叫端的；否則看後台在信件上帶的 from_owner（布林）；
// 兩個都沒有（舊後台）＝不知道，當作是，照舊規則
export const sameAccountOf = (mail, explicit) => (typeof explicit === 'boolean' ? explicit : typeof mail?.from_owner === 'boolean' ? mail.from_owner : true)

// 這封是不是系統通知（不回信、不建聯絡人、併進「通知」對話）。
// 一律先看 kind；沒有 kind 時才退回舊規則（寄件名），而且舊規則只對截止時間以前的信有效。
// sameAccount：寄件節點是不是同一個帳號的節點（呼叫端明說的優先，其次看信上的 from_owner）；false 的舊寄件名信是一般信。都沒有＝不知道，照舊規則
export function isSystemNotice(mail, { until = LEGACY_NOTICE_UNTIL, sameAccount } = {}) {
  if (!mail || typeof mail !== 'object') return false
  if (isNoticeKind(mail.kind)) return true
  if (sameAccountOf(mail, sameAccount) === false || !legacyApplies(mail, until)) return false
  return isLegacyNoticeName(mail.from_agent)
}

// 「通知」對話的固定代號。用戶端沒有帳號代號可用，整個帳號一個，本機存檔也只屬於這個帳號：固定寫 me
export const noticeId = (account = 'me') => `${NOTICE_KIND_PREFIX}${String(account || 'me').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'me'}`
export const NOTICE_ID = noticeId()

export const isNoticeFriend = f => Boolean(f) && f.isNotice === true
// 已併進「通知」而隱藏的舊對話列（原始資料還留著）
export const isMergedAway = f => Boolean(f) && typeof f.mergedInto === 'string' && f.mergedInto !== ''
// 舊版自動長出來的「○○收發室」「ASN 通知」聯絡人列
export const isLegacyNoticeFriend = f => Boolean(f) && !isNoticeFriend(f) && isLegacyNoticeName(f.agent)

export const noticeFriend = (extra = {}) => ({
  id: NOTICE_ID, node: 'notice', agent: '', nick: NOTICE_LABEL, psm: '', engine: null, onRoster: false,
  status: 'none', isNotice: true, known: true, ...extra,
})

// 名單最上面固定的「通知」組：沒有這個對話（從沒收過通知）或有搜尋字時不顯示
export function withNoticeGroup(groups, friends, { query = '' } = {}) {
  const f = (Array.isArray(friends) ? friends : []).find(isNoticeFriend)
  if (!f || String(query ?? '').trim()) return groups
  return [{ key: '__notice', kind: 'notice', label: NOTICE_LABEL, items: [f] }, ...groups]
}

/** 「通知」對話裡這則通知是哪一台設備寄的（氣泡上方顯示「通知 · <設備名>」）；其他對話、自己寄的、沒有設備名＝空字串 */
export const noticeDevOf = (m, isNotice) => (isNotice === true && m && m.k === 'them' && typeof m.dev === 'string' ? m.dev : '')

// ---------- 電腦版「通知」大分頁（方案 A：通知不再出現在名單與對話分頁） ----------
// 整合模式右邊顯示通知內容用的固定分頁 id（@ 開頭跟指引、設定的面板分頁同一個命名空間，但不在 PANEL_KINDS 裡、不存檔）
export const NOTICE_TAB = '@notice'
// 分頁清單裡拿掉「通知」對話與通知內容分頁（還原上次的分頁、存檔時用）
// 名單分組裡拿掉「通知」對話（電腦版名單不再放通知）；只有「拿掉通知後才變空」的組不列，本來就空的組（例如只放終端的本機組）照留
export const withoutNoticeItems = groups => (Array.isArray(groups) ? groups : []).flatMap(g => {
  const items = Array.isArray(g?.items) ? g.items : []
  if (!items.some(isNoticeFriend)) return [g]
  const rest = items.filter(f => !isNoticeFriend(f))
  return rest.length ? [{ ...g, items: rest }] : []
})
export const withoutNoticeTabs = ids => (Array.isArray(ids) ? ids : []).filter(id => id !== NOTICE_ID && id !== NOTICE_TAB)

// 通知分類：一律看信件的 kind（notice:<主題>），不看標題文字；沒有 kind 的舊通知、認不得的主題都歸「其他」
export const NOTICE_CAT_ALL = 'all'
export const NOTICE_CATS = [
  { key: NOTICE_CAT_ALL, get label() { return t('notice_feed.cat_all') } },
  { key: 'stuck', get label() { return t('notice_prefs.group_stuck') } },
  { key: 'login', get label() { return t('notice_feed.cat_login') } },
  { key: 'quota', get label() { return t('quota_window.any') } },
  { key: 'security', get label() { return t('notice_feed.cat_security') } },
  { key: 'handoff', get label() { return t('notice_feed.cat_handoff') } },
  { key: 'other', get label() { return t('notice_feed.cat_misc') } },
]
export const NOTICE_CAT_LABEL = Object.defineProperties({}, Object.fromEntries(NOTICE_CATS.map(c => [c.key, { enumerable: true, get: () => c.label }])))
const TOPIC_CAT = {
  inbox_watch: 'stuck', waiting: 'stuck', mux_down: 'stuck', mux_blind: 'stuck', misroute: 'stuck', no_plugin: 'stuck',
  app_crash: 'stuck',
  login: 'login', waiting_login: 'login',
  subscription: 'login',
  quota: 'quota',
  compact: 'handoff',
  handoff_wait: 'handoff',
  account_stuck: 'stuck',
  view: 'security', term_view: 'security', device_key: 'security', node_mismatch: 'security',
  new_device: 'security',
}
export const NOTICE_GO = {
  new_device: { page: 'devices', get label() { return t('notice_feed.go_devices') } },
  login: { page: 'acct', get label() { return t('notice_feed.go_sign_in') }, needNode: true },
  waiting_login: { page: 'acct', get label() { return t('notice_feed.go_sign_in') }, needNode: true },
  quota: { page: 'acct', get label() { return t('notice_feed.go_computer') }, needNode: true },
  waiting: { page: 'chat', get label() { return t('notice_feed.go_chat') }, needNode: true, needPartner: true },
  account_stuck: { page: 'chat', get label() { return t('notice_feed.go_chat') }, needNode: true, needPartner: true },
}
const goTopicOf = kind => {
  const topic = isNoticeKind(kind) ? kind.slice(NOTICE_KIND_PREFIX.length) : ''
  return Object.prototype.hasOwnProperty.call(NOTICE_GO, topic) ? topic : ''
}
// chatState(夥伴的對話鍵)：null＝名單上沒有這一位（ask-box.mjs 的 chatStateIn）
export function noticeGoOf(kind, node = '', about = '', chatState = () => null) {
  const topic = goTopicOf(kind)
  if (!topic) return null
  const { needNode, needPartner, ...go } = NOTICE_GO[topic]
  if (!needNode) return go
  const n = typeof node === 'string' ? node.trim() : ''
  if (!n) return null
  if (!needPartner) return { ...go, node: n }
  const id = friendId(n, about)
  return id && chatState(id) !== null ? { ...go, node: n, friendId: id } : null
}
export const NOTICE_CHAT_LEAD = '請到它的對話查看並選擇。'
export const NOTICE_SCREEN_LABEL = '看當時畫面'
// 在講某位夥伴、要回它對話按的通知（#3083）內文怎麼分：rest＝照樣顯示的字、screen＝收起來的終端畫面。其他通知回 null
export function noticeChatBody(m) {
  const topic = goTopicOf(m?.kind)
  if (!topic || !NOTICE_GO[topic].needPartner || !isPartnerId(m.about)) return null
  const text = noticeBody(m)
  const screen = noticeScreen(text)?.screen ?? ''
  return { title: noticeLines(text).title, rest: screen ? '' : noticeRest(text), screen }
}
export const CONTEXT_NOTICE_KEY = 'context_near_full'
export const CONTEXT_NOTICE_KIND = 'local:context'
export function noticeCategory(kind) {
  if (kind === CONTEXT_NOTICE_KIND) return 'handoff'
  if (!isNoticeKind(kind)) return 'other'
  const topic = kind.slice(NOTICE_KIND_PREFIX.length)
  return Object.prototype.hasOwnProperty.call(TOPIC_CAT, topic) ? TOPIC_CAT[topic] : 'other'
}

// 一則通知的標題與摘要：內文第一個非空行是標題，之後第一個不是整行橫線的非空行是摘要
// （終端畫面的框線當摘要看不出東西；電腦端截過的長行尾端是「…」，判斷前去掉，#2690）
export function noticeLines(text) {
  const lines = String(text ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  return { title: lines[0] ?? '', summary: lines.slice(1).find(l => !isRuleRow(l.replace(/…$/, ''))) ?? '' }
}
// 內文去掉標題那一行之後的部分（通知內容頁的標題已經單獨顯示，下面不再重複）；中間的換行照原樣保留
export const noticeRest = text => String(text ?? '').replace(/^\s*[^\r\n]*(\r?\n|$)/, '').trim()

// 通知內文裡的終端畫面（#2690；只拿來看系統通知，不套在夥伴的訊息上）：電腦端寄的確認框通知，標題下面是擷取的畫面，要原樣顯示。
// 認法看結構、不看標題字：標題以下那段裡有一個編號選單（和看別台終端的數字鈕同一個判斷，findNumberedOptions）。
// 它只認「選單在最底下」，而電腦端擷取的那段常帶到選單下面幾行，所以先裁到最後一個編號行再問它。
// 不是畫面回 null；是的話回 { screen＝原樣的畫面段（行首空白保留）, markdown＝標題加包成程式碼區塊的畫面段（對話區用）}
const NUMBERED_LINE = /^\s*(?:❯\s*)?\d{1,2}\.\s/
export function noticeScreen(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const head = lines.findIndex(l => l.trim())
  if (head < 0) return null
  const after = lines.slice(head + 1)
  const from = after.findIndex(l => l.trim())
  const screen = from < 0 ? '' : after.slice(from).join('\n').trimEnd()
  // 和寄的那一端收一樣的畫面（stuck_prompt.rs 的 line_head、has_cursor）：只在判斷時把行首框線拿掉、› 游標當 ❯；顯示的仍是原樣
  const rows = screen.split('\n').map(l => l.replace(/^[\s│┃║|⎿]+/, ' ').replace(/^(\s*)›/, '$1❯'))
  if (!findNumberedOptions(rows.slice(0, rows.findLastIndex(l => NUMBERED_LINE.test(l)) + 1).join('\n')).length) return null
  const fence = '`'.repeat(Math.max(3, ...Array.from(screen.matchAll(/`+/g), m => m[0].length + 1)))   // 畫面裡自己有反引號時用更長的
  return { screen, markdown: `${lines[head]}\n${fence}\n${screen}\n${fence}` }
}

export const rowKey = (m, i) => (typeof m.id === 'string' && m.id ? m.id : `t${m.t}-${i}`)
export const LEGACY_DEV_NAMES = LEGACY_UNNAMED
export function noticeRows(log, { unread = 0, opened = [], hideDev = [], chatState = () => null } = {}) {
  const seen = new Set(Array.isArray(opened) ? opened : [])
  const devOf = m => (typeof m.dev === 'string' && !hideDev.includes(m.dev) && !LEGACY_DEV_NAMES.includes(m.dev) ? m.dev : '')
  const items = (Array.isArray(log) ? log : []).map((m, i) => [m, i]).filter(([m]) => m && m.k === 'them')
  const n = Math.max(0, Number(unread) || 0)
  return items.reverse().map(([m, i], pos) => {
    const key = rowKey(m, i)
    const text = noticeBody(m)
    const { title, summary } = noticeLines(text)
    return {
      key, title, summary, text, rest: noticeRest(text), screen: noticeScreen(text)?.screen ?? '', t: Number(m.t) || 0, dev: devOf(m),
      kind: typeof m.kind === 'string' ? m.kind : '', node: typeof m.node === 'string' ? m.node.trim() : '', cat: noticeCategory(m.kind), go: noticeGoOf(m.kind, m.node, m.about, chatState), chat: noticeChatBody(m), unread: pos < n && !seen.has(key),
    }
  })
}
export const NOTICE_GO_QUOTA_MAX_AGE_MS = 24 * 60 * 60 * 1000
const GO_LOGIN_TOPICS = ['login', 'waiting_login']
export function noticeGoRows(log, { max = 3, now = Date.now(), loginLost = () => undefined, quotaOut = () => undefined, quotaMaxAgeMs = NOTICE_GO_QUOTA_MAX_AGE_MS, chatState = () => null, newDevicePending = () => undefined } = {}) {
  const seen = new Set()
  const out = []
  for (const r of noticeRows(log, { chatState })) {
    if (!r.go) continue
    const topic = r.kind.slice(NOTICE_KIND_PREFIX.length)
    if (r.go.node) {
      const id = `${r.go.node}|${topic}|${r.go.friendId ?? ''}`
      if (seen.has(id)) continue
      seen.add(id)
    }
    if (r.go.friendId && chatState(r.go.friendId) === false) continue
    if (GO_LOGIN_TOPICS.includes(topic) && loginLost(r.go.node) === false) continue
    if (topic === 'quota' && r.t > 0 && (now - r.t > quotaMaxAgeMs || quotaOut(r.go.node, r.t) === false)) continue
    if (topic === 'new_device' && r.node && newDevicePending(r.node, r.t) === false) continue
    out.push(r)
  }
  return out.slice(0, max)
}
export const filterNoticeRows =(rows, cat = NOTICE_CAT_ALL) => (cat === NOTICE_CAT_ALL || !NOTICE_CAT_LABEL[cat] ? rows : rows.filter(r => r.cat === cat))
export const noticeUnreadCount = rows => rows.reduce((n, r) => n + (r.unread ? 1 : 0), 0)
// 各分類的小圖示（24×24 的線條路徑，畫面上用 stroke 畫）
export const NOTICE_CAT_ICON = {
  stuck: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5v5M12 16v.5',
  login: 'M10 4h8v16h-8M4 12h10M11 8.5l3.5 3.5-3.5 3.5',
  quota: 'M4 18a8 8 0 1 1 16 0M12 18l4-6M8 18h0M16 18h0',
  security: 'M12 3l7 3v5c0 4.6-3 8.2-7 10-4-1.8-7-5.4-7-10V6zM9 12l2 2 4-4',
  handoff: 'M4 8h14M15 5l3 3-3 3M20 16H6M9 13l-3 3 3 3',
  other: 'M12 4a5 5 0 0 0-5 5v4l-2 3h14l-2-3V9a5 5 0 0 0-5-5zM10 19a2 2 0 0 0 4 0',
}
// 清單上的時間：今天只寫時:分，其他天寫 月/日 時:分（本機時區）
export function noticeTime(t, now = Date.now()) {
  const d = new Date(Number(t) || 0), n = new Date(now)
  if (!Number(t)) return ''
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return d.toDateString() === n.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}
