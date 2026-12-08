// 名單視窗的頁籤、群組列與廣告輪播（純邏輯，node 與瀏覽器都能跑）。
import { isAsnWindow, isDeviceLiveStatus } from './roster.mjs'
import { deviceNameOf, unnamedLabelOf } from '../device/device-known.mjs'
import { ACTIVITY_LEVELS, activityRank, levelOf } from './activity.mjs'
import { applyDeviceOrder, deviceFriends, isDeviceHidden, isDeviceRemoved } from '../device/device-order.mjs'
import { modelVendorKey } from './vendor-icons.mjs'
import { STATUS_NOTE } from '../partner/partner-status.mjs'
import { isArchived } from '../partner/archive.mjs'

// 名單上方的四個大分頁（0.2.18，和手機同樣的字、同樣的順序；#1429 起順序是夥伴、對話、設定、通知）：對話＝活動中的對話（夥伴與群組）；夥伴＝依設備分組的全部夥伴（左邊直排的設備頁籤在這一頁裡）；
// 通知＝系統通知（方案 A：不出現在名單與對話分頁）；設定＝設定分類（使用指引是其中一列）。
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
// 舊版的頁籤鍵：「群組」併進「對話」（建立／加入群組在對話分頁最上面）
const LEGACY_TABS = { groups: 'chats' }
// 名單頁籤的鍵：舊存檔／設定若寫著已拿掉的頁籤（例如舊版的通知紀錄頁籤）或任何不認得的值，一律當沒有，退回名單第一頁；舊的「群組」換成「對話」
export const normalizeTab = (key, validKeys = []) => (LEGACY_TABS[key] ?? (FIXED_TABS.some(t => t.key === key) || validKeys.includes(key) ? key : ''))
// 目前的畫面屬於哪一個大分頁：使用指引在設定底下；其餘不是固定畫面的都是夥伴（某個設備頁籤）
export const topOf = tab => (tab === 'guide' ? 'settings' : FIXED_TABS.some(t => t.key === tab) ? tab : 'partners')
export const DEVICE_TAB_MAX = 6   // 設備頁籤超過 6 個時，第 6 個起收進「更多」
export const MORE_KEY = 'more'

// 名字後面的灰字狀態：線上不加
// 狀態字來自 partner-status.mjs 的唯一對照表（要重新登入、額度用完、狀態不明也在這裡顯示）
export const statusNote = status => (Object.prototype.hasOwnProperty.call(STATUS_NOTE, status) ? `(${STATUS_NOTE[status]})` : '')

// 組標題（夥伴層級，不是設備層級：這裡數的是一位位夥伴，沒帶 status 的舊資料照舊當成線上，所以刻意保留「非離線」寫法，不用設備層級的在線白名單）：依狀態分的組只寫人數「線上 (3)」；其他組寫「名稱 (線上數/總數)」，線上＝非離線
export function groupHeading(g) {
  const items = g?.items ?? []
  if (g?.kind === 'notice') return g.label
  if (g?.kind === 'archived') return `${g.label}（${items.length}）`   // 名單最底下收合的「已封存」群組
  if (g?.kind === 'status') return `${g.label} (${items.length})`
  return `${g?.label ?? ''} (${items.filter(c => c.status !== 'offline').length}/${items.length})`
}

// ---------- 設備頁籤 ----------
// 每台設備一個頁籤：本機永遠第一，其餘「有人在線」的在前、整台都離線的排後面，各組內照收發室名單順序，名單裡已消失但有對話紀錄的排在該組最後。
// 超過 DEVICE_TAB_MAX 個時，第 DEVICE_TAB_MAX 個起收進「更多」；本機不會被收進去。
// 回傳 { all, visible, more, hidden }：每項 { key, label, short, unread, online, total }；more 為空代表不需要「更多」。
export const shortOf = label => Array.from(String(label ?? '').trim())[0]?.toUpperCase() ?? '?'
export function deviceTabs(friends, { selfNode, selfName = '', nodeNames = null, nodeOrder = [], deviceOrder = [], shown = [], removed = [], max = DEVICE_TAB_MAX } = {}) {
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
  const gone = rest.filter(t => !rank.has(t.key)).sort((a, b) => a.label.localeCompare(b.label, 'zh-Hant'))
  // 本機第一；其餘有人在線的設備在前、整台都離線的排後面（各組內維持名單順序）；與設定的設備頁籤、手機同一個規則
  const ordered = [...inRoster, ...gone].map((t, i) => ({ t, i })).sort((a, b) => (a.t.online > 0 ? 0 : 1) - (b.t.online > 0 ? 0 : 1) || a.i - b.i).map(x => x.t)
  // 手動順序（設定檔的 deviceOrder）蓋過上面的自動規則；沒排過的設備照自動規則接在後面。整台離線且夥伴全封存的設備不列（hidden），手動顯示過的除外
  const placed = applyDeviceOrder([by.get(selfNode), ...ordered], { selfNode, deviceOrder }).filter(t => !isDeviceRemoved(t.key, removed, { selfNode })).map(t => ({ ...t, short: shortOf(t.label) }))
  const hidden = placed.filter(t => isDeviceHidden(t.key, friends, { selfNode, shown }))
  const all = placed.filter(t => !hidden.includes(t))
  if (all.length <= max) return { all, visible: all, more: [], hidden }
  return { all, visible: all.slice(0, max - 1), more: all.slice(max - 1), hidden }
}
// 頁籤上的未讀紅點：該頁籤有未讀；「更多」＝收進去的設備任一有未讀
export const tabUnread = t => t.unread || 0
export const moreUnread = more => more.reduce((n, t) => n + tabUnread(t), 0)
// 群組的未讀加總：所有群組的未讀加起來（群組清單的列都有 unread）
export const groupsUnread = rows => (Array.isArray(rows) ? rows : []).reduce((n, r) => n + (Number(r?.unread) || 0), 0)
// 某設備的好友清單：線上／忙碌在前、離線在後（同級照名字）；match 為搜尋
export function deviceItems(friends, key, match = () => true) {
  const rank = s => (s === 'offline' ? 1 : 0)
  return friends.filter(f => !isAsnWindow(f) && (f.node ?? '') === key && match(f)).sort((a, b) => rank(a.status) - rank(b.status) || a.nick.localeCompare(b.nick, 'zh-Hant'))
}

// ---------- 群組列（room_list 的唯讀結果）：最近有動靜的在前 ----------
export function groupRows(rooms) {
  const rows = []
  for (const r of Array.isArray(rooms) ? rooms : []) {
    if (!r || typeof r.id !== 'string') continue
    const count = Array.isArray(r.members) ? r.members.length : (Array.isArray(r.mine) ? r.mine.length : 0)
    rows.push({
      id: r.id, name: String(r.name || r.id), count,
      last: r.last_body ? `${r.last_from_name ? `${r.last_from_name}：` : ''}${String(r.last_body).replace(/\s+/g, ' ').slice(0, 40)}` : '',
      at: Date.parse(r.last_at ?? r.created_at) || 0,
    })
  }
  return rows.sort((a, b) => b.at - a.at)
}

// ---------- 廣告：底部小輪播與整合模式「開始」頁的大幅輪播共用這份資料。自家產品宣傳＋一則招租，輪播。不用任何 AdSense 或外部廣告程式碼 ----------
// 平常從官網 site/public/ads.json 線上抓（Rust 的 ads_fetch）；下面這份是打包備用，抓不到時才用，key 集合要跟 ads.json 一致（有守門測試）。
// 可點的網址只准 https 且網域在 Rust 端 ads.rs 的 ALLOWED_HOSTS 內。正見＝Yooliang/policy-tw 的 README（政見追蹤平台、每筆都附來源網址）。
// 招租的聯絡方式還沒給：AD_CONTACT_URL 是空字串時，招租那則照常輪播顯示，但按鈕不可點、不會開任何網址。
export const AD_CONTACT_URL = ''
export const ADS = [
  { key: 'cloud-agent', badge: 'TIP', title: '邀請你的雲端代理', sub: '把雲端上的 AI 夥伴加成好友', cta: '', url: '', hue: 205 },
  { key: 'privacy', badge: '', title: '隱私說明', sub: 'ASN 收什麼、不收什麼，一頁講清楚', cta: '去看看', url: 'https://asnmessenger.web.app/privacy', hue: 190 },
  { key: 'policy', badge: '', title: '正見', sub: '追蹤政見做到多少，附來源', cta: '看看', url: 'https://policy-tw.web.app', hue: 170 },
  { key: 'rent', badge: '', title: '廣告位招租', sub: '這個位置可以放你的廣告', cta: '洽詢', url: AD_CONTACT_URL, hue: 48 },
]
// 線上抓到的清單（Rust 端 ads_fetch 已驗證過）：是非空陣列才採用，否則用打包備用。內容一律當純文字顯示
export const pickAds = (remote, fallback = ADS) => (Array.isArray(remote) && remote.length > 0 ? remote : fallback)
// 大幅廣告可以用官網上的網頁（iframe）：只認官網 /ads/ 底下的 https 網址（Rust 端已驗證，這裡再擋一次）；5 秒內沒載入完就退回樣板
export const AD_PAGE_PREFIX = 'https://asnmessenger.web.app/ads/'
export const AD_PAGE_MS = 5000
export const adPageUrl = a => (typeof a?.page === 'string' && a.page.startsWith(AD_PAGE_PREFIX) && a.page.length <= 200 && !/[\s"'<>\\]/.test(a.page) ? a.page : '')
// 小輪播的圖：只認 Rust 端轉好的 png／webp data URI（CSP 的 img-src 不必放寬）；沒有或格式不對＝空字串，退回樣板
export const adImageSrc = a => (typeof a?.smallImage === 'string' && /^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/.test(a.smallImage) ? a.smallImage : '')
export const AD_MS = 6000
export const nextAd = (i, n = ADS.length) => (n > 0 ? (i + 1) % n : 0)
export const prevAd = (i, n = ADS.length) => (n > 0 ? (i - 1 + n) % n : 0)
// 大幅廣告的小圓點：直接跳到第 i 則（超出範圍就夾回合法值）
export const goAd = (i, n = ADS.length) => (n > 0 && Number.isInteger(i) ? Math.min(Math.max(i, 0), n - 1) : 0)
// 有網址才可點；招租在聯絡網址還沒給時＝不可點
export const adClickable = ad => typeof ad?.url === 'string' && ad.url !== ''
export const adUrls = () => [...new Set(ADS.map(a => a.url).filter(Boolean))]
// 點廣告：有網址才呼叫 open（桌面版＝Rust 的 open_url，再比對白名單）；沒有網址（招租尚未填聯絡方式、純文字那種）什麼都不做
export function openAdWith(ad, open) {
  const u = typeof ad?.url === 'string' ? ad.url : ''
  if (!u) return false
  open(u)
  return true
}

// ---------- 設備頁裡的分組 ----------
// mode＝'status'：活躍／閒置／離線（#347，看 f.activity，不再看忙閒）；mode＝'engine'：Claude／Gemini／Grok…（沒回報類型的歸「其他」，排最後）。空的組不列。
const STATUS_GROUPS = ACTIVITY_LEVELS
const ENGINE_ORDER = ['claude', 'gemini', 'grok', 'codex', 'deepseek', 'minimax']
const ENGINE_LABEL = { claude: 'Claude', gemini: 'Gemini', grok: 'Grok', codex: 'Codex', deepseek: 'DeepSeek', minimax: 'MiniMax', aegis: 'Aegis', gpt: 'GPT', acp: 'ACP', asn: 'ASN', pi: 'Pi' }
// 節點回報的 kind 只有這幾個值可以拿來推斷廠商；'other' 不採用
const KIND_VENDORS = ['claude', 'gpt', 'gemini', 'grok']
// 廠商：好友自己回報的 engine 優先；沒回報（null）就用所在節點的 kind（claude／gpt／gemini／grok）；都沒有＝其他
export const engineKey = f => {
  const e = String(f?.engine ?? '').trim().toLowerCase()
  if (e) return e
  const k = String(f?.kind ?? '').trim().toLowerCase()
  return KIND_VENDORS.includes(k) ? k : 'other'
}
// 顯示廠商（分頁依廠商、名單的廠商圖用）：pi 只是執行殼，取名單 model 的提供者，對不到退回 pi；其他引擎＝engineKey。
// 管理判斷（開關、切換模型、接手、能不能通話）一律用 engineKey／partnerEngine，不要用這個。
export const displayVendorKey = f => {
  const k = engineKey(f)
  return k === 'pi' ? (modelVendorKey(f?.model) ?? 'pi') : k
}
export const engineRank = k => (k === 'other' ? 1e3 : ENGINE_ORDER.includes(k) ? ENGINE_ORDER.indexOf(k) : 100)
export const engineLabel = k => ENGINE_LABEL[k] ?? (k === 'other' ? '其他' : k.charAt(0).toUpperCase() + k.slice(1))
export function groupInDevice(items, mode = 'status', cmp = null) {
  if (mode === 'engine') {
    const by = new Map()
    for (const f of items) { const k = displayVendorKey(f); if (!by.has(k)) by.set(k, []); by.get(k).push(f) }
    const keys = [...by.keys()].sort((a, b) => engineRank(a) - engineRank(b) || a.localeCompare(b))
    const st = activityRank
    return keys.map(k => ({ key: `engine:${k}`, kind: 'engine', label: engineLabel(k),
      items: by.get(k).slice().sort(cmp ?? ((a, b) => st(levelOf(a)) - st(levelOf(b)))) }))
  }
  return STATUS_GROUPS.map(([k, label]) => ({ key: `status:${k}`, kind: 'status', label, items: items.filter(f => levelOf(f) === k).sort(cmp ?? ((a, b) => String(a.nick ?? '').localeCompare(String(b.nick ?? ''), 'zh-Hant'))) }))
    .filter(g => g.items.length)
}
