// 設備詳情的「辨認區」（#1829）：讓人一眼認得這是哪一台——名字、建立時間、平台、最後在線時間（代號末 4 碼只用在名字空白時的標題，詳情不列，#1860）。
// 電腦、手機、網頁共用這一份：文字、整理資料的規則（名字空白時的線索、時間怎麼寫）、畫面元件都只在這裡。
// 資料都是現有的：名單成員（nodeFacts：建立時間、最後在線）、後台回報的平台、節點代號；建立時間後台沒給就整列不放；最後在線沒有紀錄寫「沒有紀錄」。
// 手機詳情（#2983）給 mark 就改畫「平台標誌＋幾行字」，沒有欄名；電腦照舊是「欄名：值」的清單。
import { agoText } from '../account/cloud-invite.mjs'

export const IDENTITY_TEXT = Object.freeze({
  title: '這台是哪一台',
  created: '建立時間',
  platform: '平台',
  seen: '最後在線',
  version: 'ASN 版本',
  minSupported: '近 14 天最低版本',
  online: '現在在線',
  noRecord: '沒有紀錄',
  firstSeen: date => `第一次見到 ${date}`,
})

export const PLATFORM_TEXT = Object.freeze({ windows: 'Windows', macos: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS' })

// 平台標誌：自繪、單色（跟著文字顏色），只用來認平台，不是各家的官方標誌。一張＝24×24 格子裡的幾個形狀 [標籤, 屬性]
const path = (d, extra = {}) => ['path', { d, ...extra }]
const PLATFORM_ICON = Object.freeze({
  windows: [path('M3 3h8.4v8.4H3zM12.6 3H21v8.4h-8.4zM3 12.6h8.4V21H3zM12.6 12.6H21V21h-8.4z', { fill: 'currentColor', stroke: 'none' })],
  macos: [path('M9 9h6v6H9zM9 9H6.8A2.8 2.8 0 1 1 9 6.8zM15 9V6.8A2.8 2.8 0 1 1 17.2 9zM15 15h2.2a2.8 2.8 0 1 1-2.2 2.2zM9 15v2.2A2.8 2.8 0 1 1 6.8 15z')],
  linux: [path('M12 2.8c-2.6 0-3.8 2-3.8 4.6 0 3-3.4 5.600-3.400 9.200 0 1.2.8 1.8 1.8 1.8M12 2.8c2.6 0 3.800 2 3.8 4.6 0 3 3.4 5.6 3.4 9.200 0 1.2-.8 1.800-1.800 1.800M8 20.500h8'), path('M10.4 8.6L12 10l1.600-1.400'), path('M10.3 6.4h.01M13.7 6.4h.01', { 'stroke-width': 2.4 }), path('M4.500 21h5M14.500 21h5')],
  android: [path('M4 18v-1.500a8 8 0 0 1 16 0V18zM7.500 9.800L5.600 6.600M16.500 9.800l1.900-3.200'), path('M8.800 14.200h.01M15.2 14.2h.01', { 'stroke-width': 2.6 })],
  ios: [['rect', { x: 6.5, y: 2.5, width: 11, height: 19, rx: 2.6 }], path('M10 5h4M10 19h4')],
  cloud: [path('M7 18.500a4.500 4.500 0 0 1-.5-9A6 6 0 0 1 18 10a4.300 4.300 0 0 1-.5 8.500z')],
  unknown: [['rect', { x: 3, y: 4, width: 18, height: 12.5, rx: 1.8 }], path('M9 20.500h6M12 16.500v4')],
})
const ICON_FRAME = Object.freeze({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })
const platformKey = platform => String(platform ?? '').toLowerCase()
/** 這台用哪一張標誌：雲端（cloud === true；null 是不確定、不當雲端）用雲，其餘看後台回報的平台，認不得用螢幕圖 */
export const platformIcon = ({ platform = '', cloud = null } = {}) => (cloud === true ? PLATFORM_ICON.cloud : PLATFORM_TEXT[platformKey(platform)] ? PLATFORM_ICON[platformKey(platform)] : PLATFORM_ICON.unknown)

/** 節點代號末 4 碼（只給辨認用；英數字以外的不算、轉大寫）。不足 4 碼就整串 */
export const nodeTail = node => String(node ?? '').replace(/[^0-9a-z]/gi, '').slice(-4).toUpperCase()

/**
 * 名字空白（或後台給的名字不合格）時的辨認線索：「電腦（X7K2）」「手機（Q9Z8）」。
 * 全畫面（設備列表、頁籤、群組分組、通知寄件者、詳情標題）都從這一個函式來；平台另外在詳情的「平台」那一列。
 * 設備名本身只有 deviceNameOf 一個來源，這裡只在它回空字串時才被用到
 */
export const unnamedClue = ({ phone = false, node = '' } = {}) => {
  const kind = phone ? '手機' : '電腦'
  const tail = nodeTail(node)
  return tail ? `${kind}（${tail}）` : kind
}

const pad = n => String(n).padStart(2, '0')
/** 「2026/11/05」（本機時區）；沒有時間（0、不是數字）回空字串。「第一次連線」的日期（#1860）用 */
export const dateText = ms => {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`
}
/** 「2026/11/05 14:32」（本機時區） */
export const dateTimeText = ms => {
  const day = dateText(ms)
  if (!day) return ''
  const d = new Date(ms)
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * 一台設備的辨認資料。
 *   named：後台記的名字合格（不合格或空白＝false，標題改用辨認線索）
 *   createdMs／seenMs：名單成員的建立時間、最後在線（毫秒；沒有＝0）
 *   online：現在是不是在線（本機一律在線）；version：本機的 ASN 版本（只有這台自己知道）
 * 回 { title, named, rows:[{ key, label, value }] }。每一列都有值（沒有資料寫「沒有紀錄」）
 */
export function deviceIdentity({ node = '', label = '', named = false, platform = '', phone = false, online = false, createdMs = 0, seenMs = 0, version = '', minSupported = '', now = Date.now() } = {}) {
  const T = IDENTITY_TEXT
  const title = named ? label : unnamedClue({ phone, node })
  const pText = PLATFORM_TEXT[String(platform ?? '').toLowerCase()] ?? ''
  const seenAgo = seenMs && seenMs <= now ? agoText(new Date(seenMs).toISOString(), now) : ''   // 時間在未來（兩台電腦時鐘差）就不寫「多久以前」
  const seen = online ? T.online : (seenMs ? `${dateTimeText(seenMs)}${seenAgo ? `（${seenAgo}）` : ''}` : T.noRecord)
  const rows = [
    ...(createdMs ? [{ key: 'created', label: T.created, value: dateTimeText(createdMs) }] : []),   // 後台沒給建立時間就整列不放（#1829 領隊拍板）
    ...(pText ? [{ key: 'platform', label: T.platform, value: pText }] : []),   // 平台拿不到就整列不放（使用者看了做不了什麼）
    { key: 'seen', label: T.seen, value: seen },   // 代號末 4 碼不在詳情裡：使用者看不到也改不了代號，寫出來沒有意義（#1860）。名字空白時的「電腦（X7K2）」照留（標題）
  ]
  if (version) rows.push({ key: 'version', label: T.version, value: String(version) })
  if (minSupported) rows.push({ key: 'minSupported', label: T.minSupported, value: String(minSupported) })
  return { title, named: Boolean(named), rows }
}

/**
 * 手機詳情的幾行字（#2983）：平台名、在不在線（或最後在線）、建立時間、第一次見到。沒有資料的那行不放。
 * mark＝{ platform, cloud, kind }；kind 是沒有平台名時顯示的類別（雲端、電腦、手機）
 */
const markLines = (identity, mark, firstSeenMs) => {
  const value = key => identity?.rows?.find(r => r.key === key)?.value ?? ''
  const T = IDENTITY_TEXT
  const seen = value('seen')
  const created = value('created')
  const first = dateText(firstSeenMs)
  return [
    { key: 'platform', value: (mark.cloud === true ? '' : PLATFORM_TEXT[platformKey(mark.platform)]) || mark.kind || '' },
    { key: 'seen', value: seen === T.online ? seen : `${T.seen} ${seen}` },
    { key: 'created', value: created ? `${T.created} ${created}` : '' },
    { key: 'first', value: first ? T.firstSeen(first) : '' },
  ].filter(l => l.value)
}

/** 畫面元件：<device-identity :identity="curDev.identity" :note="…">（電腦版設定頁、手機設備頁共用；樣式 .dvid 在 style.css） */
export const DeviceIdentity = {
  name: 'DeviceIdentity',
  props: {
    identity: { type: Object, required: true },
    note: { type: String, default: '' },
    busy: { type: Boolean, default: false },       // busy＝note 前面轉圈（#2158：正在讀這台的帳號資料）
    mark: { type: Object, default: null },          // 手機詳情（#2983）：給了就畫平台標誌版（markLines）
    firstSeenMs: { type: Number, default: 0 },      // 手機詳情：這台第一次被認得的時間（只寫到日）
  },
  setup(props) {
    const { h } = globalThis.Vue
    const list = () => h('dl', { class: 'dvid-kv' }, (props.identity?.rows ?? []).flatMap(r => [
      h('dt', { key: `${r.key}-t` }, r.label),
      h('dd', { key: `${r.key}-d`, class: ['dvid-v', `dvid-${r.key}`] }, r.value),
    ]))
    const marked = () => h('div', { class: 'm-dv-devrow' }, [
      h('span', { class: 'm-dv-logo', 'aria-hidden': 'true' }, [h('svg', ICON_FRAME, platformIcon(props.mark).map(([tag, attrs]) => h(tag, attrs)))]),
      h('span', { class: 'm-dv-devname' }, markLines(props.identity, props.mark, props.firstSeenMs).map((l, i) => h(i ? 'small' : 'b', { key: l.key, class: ['dvid-v', `dvid-${l.key}`, ...(i ? ['m-fine'] : [])] }, l.value))),
    ])
    return () => h('div', { class: 'dvid', role: 'group', 'aria-label': props.mark ? IDENTITY_TEXT.platform : IDENTITY_TEXT.title }, [
      props.mark ? marked() : list(),
      props.note ? h('p', { class: 'dvid-note', role: 'status' }, [props.busy ? h('span', { class: 'asn-spin', 'aria-hidden': 'true' }) : null, props.busy ? ' ' : null, props.note]) : null,
    ])
  },
}
