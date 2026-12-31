// 名單視窗的頁籤與廣告輪播（純邏輯，node 與瀏覽器都能跑）。
import { isAsnWindow, isDeviceLiveStatus } from './roster.mjs'
import { deviceNameOf, unnamedLabelOf } from '../device/device-known.mjs'
import { STATUS_GROUP_LEVELS, activityRank, levelOf, needsYouFirst, statusGroupOf } from './activity.mjs'
import { applyDeviceOrder, deviceFriends, isDeviceHidden, isDeviceRemoved } from '../device/device-order.mjs'
import { modelVendorKey } from './vendor-icons.mjs'
import { SERVICE_ENGINE, vendorOfEngine } from '../partner/partner-vendor.mjs'
import { PLATE_LABEL, STATUS_NOTE, onTaskAwayText } from '../partner/partner-status.mjs'
import { isArchived } from '../partner/archive.mjs'
import { currentLang } from '../i18n/lang.mjs'
import { t } from '../i18n/t.mjs'
import { byName } from '../core/value.mjs'

export const TOP_TABS = [
  { key: 'partners', label: '夥伴' },
  { key: 'chats', label: '對話' },
  { key: 'settings', label: '設定' },
  { key: 'notice', label: '通知' },
]
// 電腦版 LINE 外觀的左側直排圖示欄（#1785）：夥伴、對話在上方；通知、設定一起靠下，設定在最底。
// DOM 順序就是畫面順序（不用 CSS order），鍵盤 Tab 的焦點順序才會跟看到的一致：夥伴→對話→通知→設定。
export const TOP_TABS_LINE = [TOP_TABS[0], TOP_TABS[1], TOP_TABS[3], TOP_TABS[2]]
// 不是設備頁籤的畫面（tab 的值）：對話、通知、使用指引（設定裡的一列）、設定
export const FIXED_TABS = [
  { key: 'chats', label: '對話' },
  { key: 'notice', label: '通知' },
  { key: 'guide', label: '使用指引' },
  { key: 'settings', label: '設定' },
]
const LEGACY_TABS = { groups: 'chats' }
export const normalizeTab = (key, validKeys = []) => (LEGACY_TABS[key] ?? (FIXED_TABS.some(t => t.key === key) || validKeys.includes(key) ? key : ''))
export const firstTabKey = (all, hidesSelf = false) => ((hidesSelf && all.find(t => t.total > 0)) || all[0])?.key ?? ''
export function createFirstLook({ web, tabs, rooms, wide, loaded, tab, open }) {
  let settled = !web
  const look = () => {
    if (settled || !loaded()) return
    const all = tabs()
    if (all.some(t => t.total > 0) || tab() !== (all[0]?.key ?? '')) { settled = true; return }
    if (rooms() < 1) return
    settled = true
    if (wide()) open('chats')
  }
  return { look, settle: () => { settled = true } }
}
export const topOf = tab => (tab === 'guide' ? 'settings' : FIXED_TABS.some(t => t.key === tab) ? tab : 'partners')
export const DEVICE_TAB_MAX = 6
export const RAIL_MIN_SLOTS = 2
export const railSlots = ({ height, padding = 0, tabHeight, gap = 0 } = {}) => {
  const h = Number(height), t = Number(tabHeight)
  if (!(h > 0) || !(t > 0)) return DEVICE_TAB_MAX
  return Math.max(RAIL_MIN_SLOTS, Math.floor((h - (Number(padding) || 0) + (Number(gap) || 0)) / (t + (Number(gap) || 0))))
}
export const MORE_KEY = 'more'

export const statusNote = (status, onTask = false) => {
  const note = onTaskAwayText({ status, onTask }) || (Object.hasOwn(STATUS_NOTE, status ?? '') ? STATUS_NOTE[status] : '')
  return note ? `(${note})` : ''
}
const plateOf = status => (Object.hasOwn(PLATE_LABEL, status ?? '') && status !== 'online' ? PLATE_LABEL[status] : '')
export const lampSay = status => (statusNote(status) ? '' : plateOf(status))
export const tabSay = (name, { status = '', onTask = false, unread = 0, panel = null, room = null } = {}) => [name, panel || room ? '' : onTaskAwayText({ status, onTask }) || plateOf(status), unread ? `${unread} 則未讀` : ''].filter(Boolean).join('，')

export function groupHeading(g) {
  const items = g?.items ?? []
  if (g?.kind === 'notice' || g?.kind === 'terms') return g.label
  if (g?.kind === 'archived' || g?.kind === 'rooms' || g?.kind === 'pinned' || g?.kind === 'project') return `${g.label}（${items.length}）`
  if (g?.kind === 'status' || g?.kind === 'unread') return `${g.label} (${items.length})`
  return `${g?.label ?? ''} (${items.filter(c => c.status !== 'offline').length}/${items.length})`
}

// ---------- 設備頁籤 ----------
// 每台設備一個頁籤：本機永遠第一，其餘「有人在線」的在前、整台都離線的排後面，各組內照收發室名單順序，名單裡已消失但有對話紀錄的排在該組最後。
// 超過 DEVICE_TAB_MAX 個時，第 DEVICE_TAB_MAX 個起收進「更多」；本機不會被收進去。
// 回傳 { all, visible, more, hidden }：每項 { key, label, short, unread, online, total }；more 為空代表不需要「更多」。
export const shortOf = label => Array.from(String(label ?? '').trim())[0]?.toUpperCase() ?? '?'
export function deviceTabs(friends, { selfNode, selfName = '', nodeNames = null, nodeOrder = [], deviceOrder = [], shown = [], removed = [], max = DEVICE_TAB_MAX, cloudOnline = [] } = {}) {
  const by = new Map(), noName = new Set()
  const slot = (key, label) => {
    if (!by.has(key)) {
      if (!label) noName.add(key)
      by.set(key, { key, label: label || unnamedLabelOf(key, { friends }), short: '', unread: 0, online: 0, total: 0 })
    }
    const t = by.get(key)
    if (label && noName.has(key)) { t.label = label; noName.delete(key) }
    return t
  }
  slot(selfNode, selfName || deviceNameOf(selfNode, { nodeNames }))   // 本機這頁籤＝自己的視窗名；其他設備＝該設備 ASN 設的名字，沒有就寫辨認線索（電腦（代號末 4 碼））
  for (const f of deviceFriends(friends)) {   // 「通知」對話不屬於任何設備：過濾規則只有 deviceFriends 一份（#1830）
    const t = slot(f.node ?? '', (f.node ?? '') === selfNode && selfName ? selfName : deviceNameOf(f.node ?? '', { nodeNames, fallback: f.device }))
    if (isAsnWindow(f)) continue   // ASN 視窗隱藏：設備頁籤照開，但不算進人數與未讀
    t.total++
    if (isDeviceLiveStatus(f.status)) t.online++   // 設備頁籤排序：有人在線的設備在前（設備層級，跟設備頁同一份判斷）
    if (!isArchived(f)) t.unread += f.unread || 0   // 已封存的收在收合的「已封存」裡，算進紅點會找不到是誰（asn#3003）
  }
  const rank = new Map(nodeOrder.map((k, i) => [k, i]))
  const rest = [...by.values()].filter(t => t.key !== selfNode)
  const inRoster = rest.filter(t => rank.has(t.key)).sort((a, b) => rank.get(a.key) - rank.get(b.key))
  const gone = rest.filter(t => !rank.has(t.key)).sort((a, b) => a.label.localeCompare(b.label, currentLang(), { numeric: true }))
  const live = t => (t.online > 0 || cloudOnline.includes(t.key) ? 0 : 1)
  const ordered = [...inRoster, ...gone].map((t, i) => ({ t, i })).sort((a, b) => live(a.t) - live(b.t) || a.i - b.i).map(x => x.t)
  const placed = applyDeviceOrder([by.get(selfNode), ...ordered], { selfNode, deviceOrder }).filter(t => !isDeviceRemoved(t.key, removed, { selfNode })).map(t => ({ ...t, short: shortOf(t.label) }))
  const hidden = placed.filter(t => isDeviceHidden(t.key, friends, { selfNode, shown, cloudOnline }))
  const all = placed.filter(t => !hidden.includes(t))
  if (all.length <= max) return { all, visible: all, more: [], hidden }
  return { all, visible: all.slice(0, max - 1), more: all.slice(max - 1), hidden }
}
export const tabUnread = t => t.unread || 0
export const moreUnread = more => more.reduce((n, t) => n + tabUnread(t), 0)
export const groupsUnread = rows => (Array.isArray(rows) ? rows : []).reduce((n, r) => n + (Number(r?.unread) || 0), 0)
export function deviceItems(friends, key, match = () => true) {
  const rank = s => (s === 'offline' ? 1 : 0)
  return friends.filter(f => !isAsnWindow(f) && (f.node ?? '') === key && match(f)).sort((a, b) => rank(a.status) - rank(b.status) || byName(a.nick, b.nick))
}

export const AD_CONTACT_URL = ''
export const ADS = [
  { key: 'cloud-agent', badge: 'TIP', title: '邀請你的雲端代理', sub: '把雲端上的 AI 夥伴加成好友', cta: '', url: '', hue: 205 },
  { key: 'privacy', badge: '', title: '隱私說明', sub: 'ASN 收什麼、不收什麼，一頁講清楚', cta: '去看看', url: 'https://myasn.app/privacy', hue: 190 },
  { key: 'policy', badge: '', title: '正見', sub: '追蹤政見做到多少，附來源', cta: '看看', url: 'https://policy-tw.web.app', hue: 170 },
  { key: 'rent', badge: '', title: '廣告位招租', sub: '這個位置可以放你的廣告', cta: '洽詢', url: AD_CONTACT_URL, hue: 48 },
]
export const pickAds = (remote, fallback = ADS) => (Array.isArray(remote) && remote.length > 0 ? remote : fallback)
export const AD_PAGE_PREFIX = 'https://myasn.app/ads/'
const AD_PAGE_PREFIXES = [AD_PAGE_PREFIX, 'https://www.myasn.app/ads/', 'https://asnmessenger.web.app/ads/']
export const AD_PAGE_MS = 5000
export const adPageUrl = a => (typeof a?.page === 'string' && AD_PAGE_PREFIXES.some(p => a.page.startsWith(p)) && a.page.length <= 200 && !/[\s"'<>\\]/.test(a.page) ? a.page : '')
export const adImageSrc = a => (typeof a?.smallImage === 'string' && /^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/.test(a.smallImage) ? a.smallImage : '')
export const AD_MS = 6000
export const nextAd = (i, n = ADS.length) => (n > 0 ? (i + 1) % n : 0)
export const prevAd = (i, n = ADS.length) => (n > 0 ? (i - 1 + n) % n : 0)
export const goAd = (i, n = ADS.length) => (n > 0 && Number.isInteger(i) ? Math.min(Math.max(i, 0), n - 1) : 0)
export const adClickable = ad => typeof ad?.url === 'string' && ad.url !== ''
export const adUrls = () => [...new Set(ADS.map(a => a.url).filter(Boolean))]
export function adOpener(caps, { openUrl, openLink }, log = (...a) => console.warn(...a)) {
  const open = caps?.desktopWindow === true ? openUrl : openLink
  return url => Promise.resolve().then(() => open(url)).catch(e => log('[ASN] 廣告的網址沒有打開', String(e?.message ?? e)))
}
export function openAdWith(ad, open) {
  const u = typeof ad?.url === 'string' ? ad.url : ''
  if (!u) return false
  open(u)
  return true
}

const STATUS_GROUPS = STATUS_GROUP_LEVELS
const ENGINE_ORDER = ['claude', 'gemini', 'grok', 'codex', 'deepseek', 'minimax', 'muse']
export const ENGINE_GROUP_KEYS = Object.freeze([...ENGINE_ORDER, 'other'])
const ENGINE_LABEL = { claude: 'Claude', gemini: 'Gemini', grok: 'Grok', codex: 'Codex', deepseek: 'DeepSeek', minimax: 'MiniMax', muse: 'Muse', aegis: 'Aegis', gpt: 'GPT', acp: 'ACP', asn: 'ASN', pi: 'Pi' }
const KIND_VENDORS = ['claude', 'gpt', 'gemini', 'grok']
export const engineKey = f => {
  const e = String(f?.engine ?? '').trim().toLowerCase()
  if (e) return e
  const k = String(f?.kind ?? '').trim().toLowerCase()
  return KIND_VENDORS.includes(k) ? k : 'other'
}
export const displayVendorKey = f => {
  const k = engineKey(f)
  return k === 'pi' ? (modelVendorKey(f?.model) ?? 'pi') : vendorOfEngine(k)
}
export const engineRank = k => (k === 'other' ? 1e3 : ENGINE_ORDER.includes(k) ? ENGINE_ORDER.indexOf(k) : 100)
export const engineLabel = k => ENGINE_LABEL[k] ?? (k === SERVICE_ENGINE ? t('engine.service') : null) ?? (k === 'other' ? '其他' : k.charAt(0).toUpperCase() + k.slice(1))
export function groupInDevice(items, mode = 'status', cmp = null) {
  if (mode === 'engine') {
    const by = new Map()
    for (const f of items) { const k = displayVendorKey(f); if (!by.has(k)) by.set(k, []); by.get(k).push(f) }
    const keys = [...by.keys()].sort((a, b) => engineRank(a) - engineRank(b) || a.localeCompare(b, currentLang()))
    const st = activityRank
    return keys.map(k => ({ key: `engine:${k}`, kind: 'engine', label: engineLabel(k),
      items: by.get(k).slice().sort((a, b) => needsYouFirst(a, b) || (cmp ?? ((x, y) => st(levelOf(x)) - st(levelOf(y))))(a, b)) }))
  }
  return STATUS_GROUPS.map(([k, label]) => ({ key: `status:${k}`, kind: 'status', label, items: items.filter(f => statusGroupOf(f) === k).sort(cmp ?? ((a, b) => byName(a.nick, b.nick))) }))
    .filter(g => g.items.length)
}

export const groupUnread = g => (g?.kind === 'archived' || g?.kind === 'unread' || g?.kind === 'notice' ? 0 : (g?.items ?? []).reduce((n, f) => n + (Number.isInteger(f?.unread) && f.unread > 0 ? f.unread : 0), 0))
