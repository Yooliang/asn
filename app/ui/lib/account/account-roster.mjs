// 帳號列表（#374 第一批，畫面）：把後台 acct_roster 回的「本人所有設備回報的各廠牌帳號與額度」整理成畫面資料。
// 電腦（list.js、設定頁、切換對話框）與手機（m.js、mobile-acct.mjs）共用這一份。純函式：不改輸入、一律回傳新物件。
// 後台回傳（supabase/migrations/20261029100000_acct_roster.sql 的 asn_relay_acct_roster）：
//   { now, accounts: [{ vendor, account, plan, windows:[{ name, left_pct, resets_at, read_at, read_node }], seen_at, seen_node, nodes:[{ node, current, reported_at }] }] }
//   windows 空陣列＝沒有額度資料；nodes 空陣列＝目前沒有任何一台還在回報它（後台保留 30 天）。
//   nodes[] 每台另有 login_failed、login_incomplete、sub_state；某台額度讀不到時多 quota_fail（timeout／rate_limited／login_expired／unavailable）與選填的 quota_ok_at
//   （該台最後一次成功讀到額度的時間，UTC 到秒的 ISO 字串）。沒有問題時這兩個鍵不存在（#3196）。
// 後台沒部署、沒登入、回錯（404／forbidden）時一律當「沒有列表」（null），畫面退回各設備自己回報的數字。
import { STATE } from '../device/device-state.mjs'
import { deviceNameOf } from '../device/device-known.mjs'
import { agoText } from './cloud-invite.mjs'
import { QUOTA_LINES, planLabel, quotaBar, resetIn } from './account-quota.mjs'
import { FIVE_HOUR_STALE_MS, STALE_MS } from '../core/freshness.mjs'
import { inDevicePageOrder } from '../device/device-order.mjs'
import { unnamedLabelOf } from '../device/device-known.mjs'
import { pctOf } from './context-usage.mjs'
import { nodeTail } from '../device/device-identity.mjs'

export const ROSTER_TEXT = {
  title: '我的帳號',
  noQuota: QUOTA_LINES.unread,   // 「額度讀不到」只有這一個說法（#1879）
  codexOff: '開 Codex 後才讀得到',
  geminiOff: '開 Gemini 視窗後才讀得到',   // Gemini 額度只有 ASN 開的 Gemini 視窗讀得到（#374 之三）
  empty: '還沒有帳號回報',
  current: '使用中',
  noList: '現在讀不到帳號列表，請稍後再開一次。',
  usedOn: '用在',
  resetPending: '已重置，待更新',
}
export const FIVE_ONLY_WEEKLY_TEXT = '這個帳號最近只回報每週額度'
const FIVE_GONE_MS = 60 * 60_000
const staleMsOf = name => (name === 'five_hour' || windowMinutes(name) === 300 ? FIVE_HOUR_STALE_MS : STALE_MS)
export const ROSTER_POLL_MS = 5 * 60_000
export const DEVICE_MAX = 8
const VENDOR_RANK = { claude: 0, codex: 1, gemini: 2, grok: 3, minimax: 4, muse: 5 }
const VENDOR_NAME = { claude: 'Claude', codex: 'OpenAI（Codex）', gemini: 'Gemini', grok: 'Grok', minimax: 'MiniMax', muse: 'Muse' }
export const NO_NODE_VENDORS = Object.freeze(['gemini', 'minimax', 'muse'])
const NO_WINDOW_TEXT = { codex: 'codexOff', gemini: 'geminiOff' }

const time = v => { const t = Date.parse(typeof v === 'string' ? v : ''); return Number.isFinite(t) ? t : null }
// 毫秒時間 → 「3 天前」「5 小時前」（沒有時間回空字串）。「我的帳號」的額度時間與設備列的「最後成功」共用這一個組字
const agoFrom = (at, now) => (Number.isFinite(at) ? agoText(new Date(at).toISOString(), now) : '')
const keyOf = (vendor, account) => `${String(vendor ?? '').toLowerCase()}\n${String(account ?? '').trim().toLowerCase()}`

/** 後台回的是不是一份能用的列表（有 accounts 陣列、沒有 error） */
export const rosterOk = r => Boolean(r && typeof r === 'object' && !r.error && Array.isArray(r.accounts))

/** 額度窗名稱 → 給人看的名字：five_hour「5 小時」、weekly「每週」；Codex 其他長度 w<分鐘數> 換成「N 天」「N 小時」「N 分鐘」 */
export function windowLabel(name) {
  if (name === 'five_hour') return '5 小時'
  if (name === 'weekly') return '每週'
  const m = /^w(\d{1,6})$/.exec(String(name ?? ''))
  const min = m ? Number(m[1]) : 0
  if (!min) return '額度'
  if (min === 300) return '5 小時'
  if (min === 10080) return '每週'
  if (min === 1440) return '每天'
  if (min % 1440 === 0) return `${min / 1440} 天`
  if (min % 60 === 0) return `${min / 60} 小時`
  return `${min} 分鐘`
}
const windowRank = name => (name === 'five_hour' ? 0 : name === 'weekly' ? 1 : 2)
const windowMinutes = name => { const m = /^w(\d+)$/.exec(String(name ?? '')); return m ? Number(m[1]) : 0 }

export function shortDevice(label, max = DEVICE_MAX, node = '') {
  const chars = Array.from(String(label ?? '').trim())
  if (!chars.length) return unnamedLabelOf(node)
  const tail = Array.from(nodeTail(node) ? `（${nodeTail(node)}）` : '')
  const cut = tail.length && chars.join('').endsWith(tail.join('')) ? tail : []
  return chars.length > max ? [...chars.slice(0, Math.min(chars.length - cut.length, max)), ...cut].join('') : chars.join('')
}

export function nodeLabelOf(friends = [], { nodeNames = null } = {}) {
  return node => deviceNameOf(node, { nodeNames, friends }) || unnamedLabelOf(node, { friends })
}

const fiveGone = (entry, w, all) => entry?.vendor === 'claude' && (w.name === 'five_hour') && (
  /ultra/i.test(String(entry?.plan ?? '')) ||
  all.some(o => o.name === 'weekly' && o.node === w.node && o.read - w.read > FIVE_GONE_MS))

function cleanWindows(entry, keepGone = false) {
  if (!Array.isArray(entry?.windows)) return []
  return entry.windows
    .map(w => ({ name: String(w?.name ?? ''), pct: pctOf(w?.left_pct), reset: time(w?.resets_at), read: time(w?.read_at), node: typeof w?.read_node === 'string' ? w.read_node : '' }))
    .filter(w => w.pct != null && w.read != null)
    .filter((w, _i, all) => keepGone || !fiveGone(entry, w, all))
    .sort((a, b) => windowRank(a.name) - windowRank(b.name) || windowMinutes(a.name) - windowMinutes(b.name))
}

const isoSecs = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')
const windowOver = (w, now) => w.reset != null && w.reset <= now
const windowOld = (w, now) => now - w.read > staleMsOf(w.name)
const oldestRead = list => list.reduce((o, w) => (!o || w.read < o.read ? w : o), null)
const lineWindows = wins => {
  const main = wins.filter(w => ['5 小時', '每週'].includes(windowLabel(w.name)))
  return main.length ? main : wins.slice(0, 1)
}
const outWindow = (wins, now) => wins.filter(w => w.pct === 0 && w.reset != null && w.reset > now).sort((a, b) => b.reset - a.reset)[0]
const zeroWithoutReset = wins => wins.some(w => w.pct === 0 && w.reset == null)

export function quotaStateOf(entry, { now = Date.now() } = {}) {
  const wins = cleanWindows(entry)
  const out = outWindow(wins, now)
  if (out) return { state: windowOld(out, now) ? 'stale' : 'exhausted', window: out.name, resets_at: isoSecs(out.reset), read_at: isoSecs(out.read) }
  const live = lineWindows(wins).filter(w => !windowOver(w, now))
  if (!live.length || zeroWithoutReset(wins)) return { state: 'unknown', window: null, resets_at: null, read_at: null }
  return { state: live.some(w => windowOld(w, now)) ? 'stale' : 'ok', window: null, resets_at: null, read_at: isoSecs(oldestRead(live).read) }
}

export function quotaTimeline(entry, { nodeLabel = node => unnamedLabelOf(node) } = {}) {
  const wins = cleanWindows(entry)
  const edges = [...new Set(wins.flatMap(w => [w.reset, w.read + staleMsOf(w.name) + 1]).filter(t => t != null))].sort((a, b) => a - b)
  const from = (start, now) => {
    const { state, window } = quotaStateOf(entry, { now })
    return { from_ms: start, state, window, over: wins.filter(w => windowOver(w, now)).map(w => w.name) }
  }
  return {
    windows: wins.map(w => ({ slot: w.name, label: windowLabel(w.name), left_pct: w.pct, resets_at_ms: w.reset, read_at_ms: w.read, read_on: w.node ? shortDevice(nodeLabel(w.node), DEVICE_MAX, w.node) : '' })),
    states: [from(0, (edges[0] ?? 1) - 1), ...edges.map(t => from(t, t))],
  }
}

export function rosterQuota(entry, opts = {}) {
  const q = rosterQuotaInner(entry, opts)
  const fiveNote = cleanWindows(entry, true).length !== cleanWindows(entry).length
  return fiveNote ? { ...q, fiveNote: FIVE_ONLY_WEEKLY_TEXT } : q
}

function rosterQuotaInner(entry, { nodeLabel = node => unnamedLabelOf(node), now = Date.now() } = {}) {
  const wins = cleanWindows(entry)
  const gone = !NO_NODE_VENDORS.includes(entry?.vendor) && (!Array.isArray(entry?.nodes) || entry.nodes.length === 0)
  const readNodesOf = list => [...new Set(list.map(w => w.node).filter(Boolean))]
  const agoOf = at => agoFrom(at, now)
  const stamp = (at, node) => {
    const ago = agoOf(at)
    const when = ago && gone ? `${ago}讀的` : ago
    return [when, node ? shortDevice(nodeLabel(node), DEVICE_MAX, node) : ''].filter(Boolean).join('・')
  }
  if (!wins.length) {
    const text = ROSTER_TEXT[NO_WINDOW_TEXT[entry?.vendor] ?? 'noQuota']
    const seenNode = typeof entry?.seen_node === 'string' ? entry.seen_node : ''
    const meta = stamp(time(entry?.seen_at), seenNode)
    return { known: false, text, parts: [text], meta, listMeta: meta, ageLabel: agoOf(time(entry?.seen_at)), readNodes: seenNode ? [seenNode] : [], resetText: '', bars: [], stale: true, exhausted: false, gone }
  }
  const expired = w => windowOver(w, now)
  const parts = wins.map(w => (expired(w)
    ? `${windowLabel(w.name)}${ROSTER_TEXT.resetPending}`
    : [`${windowLabel(w.name)}剩 ${w.pct}%`, stamp(w.read, '')].filter(Boolean).join('・')))
  const devices = [...new Set(wins.filter(w => w.node).map(w => shortDevice(nodeLabel(w.node), DEVICE_MAX, w.node)))].slice(0, 2)
  const listMeta = devices.join('、')
  const inLine = lineWindows(wins)
  const live = inLine.filter(w => !expired(w))
  const out = outWindow(wins, now)
  const resetText = out ? resetIn(new Date(out.reset).toISOString(), now, `${windowLabel(out.name)}額度`) : ''
  const bars = inLine.filter(w => !expired(w)).map(w => quotaBar(w.name, windowLabel(w.name), w.pct, w.reset != null ? new Date(w.reset).toISOString() : undefined, now))
  if (!live.length) {
    const o = oldestRead(inLine)
    return { known: false, text: ROSTER_TEXT.resetPending, parts, meta: stamp(o.read, o.node), listMeta, ageLabel: agoOf(o.read), readNodes: readNodesOf(inLine), resetText, bars, stale: true, exhausted: Boolean(out), gone }
  }
  const oldest = oldestRead(live)
  const staleWins = live.filter(w => windowOld(w, now))
  const stale = staleWins.length > 0
  const shown = stale ? oldestRead(staleWins) : oldest
  return {
    known: true, text: live.map(w => `${windowLabel(w.name)}剩 ${w.pct}%`).join('、'), parts,
    meta: stamp(oldest.read, oldest.node), listMeta,
    ageLabel: agoOf(shown.read), readNodes: readNodesOf(live),
    resetText, bars,
    stale, exhausted: Boolean(out), gone,
  }
}

// ---- 這台自己目前登入的 Claude 帳號（#1883）：本機的查詢狀態 claude_quota_state ----
const STATE_TEXT = { login_expired: QUOTA_LINES.loginExpired, rate_limited: QUOTA_LINES.rateLimited, unavailable: QUOTA_LINES.unavailable }

/** claude_quota_state 的回傳 → 乾淨的狀態（形狀不對、沒有指令一律當 none）：{ email, status, readAt, windows } */
export function normalizeQuotaState(raw) {
  const status = ['ok', 'login_expired', 'rate_limited', 'unavailable'].includes(raw?.status) ? raw.status : 'none'
  const email = typeof raw?.email === 'string' && raw.email.trim() ? raw.email.trim().toLowerCase() : ''
  const windows = status === 'ok' && Array.isArray(raw?.windows) ? raw.windows.filter(w => pctOf(w?.left_pct) != null && time(w?.read_at) != null) : []
  return { email, status: status === 'ok' && !windows.length ? 'none' : status, readAt: typeof raw?.read_at === 'string' ? raw.read_at : '', windows }
}

const stubQuota = text => ({ known: false, text, parts: [text], meta: '', listMeta: '', ageLabel: '', readNodes: [], resetText: '', bars: [], stale: true, exhausted: false, gone: false })

/**
 * 這台電腦上一個 Claude 帳號的額度顯示：
 * - 這台目前登入的帳號（current）：查詢成功就用本機剛讀到的窗；失敗用固定的一句話寫原因（不沿用舊數字）；還沒讀過就看後台列表，沒有就寫「讀取中」
 * - 其他帳號（帳號庫裡沒在用的）：只看後台列表（別台最後一次讀數），沒有就寫「額度讀不到」
 * state＝normalizeQuotaState 的結果；roster＝後台列表（可為 null）；回形狀同 rosterQuota
 */
export function selfClaudeQuota(state, email, { current = false, roster = null, nodeLabel, now = Date.now() } = {}) {
  const st = state && typeof state === 'object' && 'windows' in state ? state : normalizeQuotaState(state)
  const entry = rosterLookup(roster)('claude', email)
  const opts = { nodeLabel, now }
  if (current && (!st.email || st.email === String(email ?? '').trim().toLowerCase())) {
    if (st.status === 'ok') return rosterQuota({ vendor: 'claude', plan: entry?.plan ?? '', windows: st.windows, nodes: [{ node: '', current: true }] }, opts)
    if (STATE_TEXT[st.status]) return stubQuota(STATE_TEXT[st.status])
    return entry ? rosterQuota(entry, opts) : stubQuota(QUOTA_LINES.reading)
  }
  return entry ? rosterQuota(entry, opts) : stubQuota(QUOTA_LINES.unread)
}

/** 查某廠牌某帳號在列表裡的那一筆（email 不分大小寫）；列表不能用就回 null 的查詢函式（永遠查不到） */
export function rosterLookup(roster) {
  if (!rosterOk(roster)) return () => null
  const map = new Map()
  for (const e of roster.accounts) if (e?.vendor && e?.account) map.set(keyOf(e.vendor, e.account), e)
  return (vendor, account) => map.get(keyOf(vendor, account)) ?? null
}

export function rosterUseOn(roster, node) {
  const uses = new Map()
  for (const e of rosterOk(roster) && node ? roster.accounts : []) {
    const n = (Array.isArray(e?.nodes) ? e.nodes : []).find(x => x?.node === node)
    if (!n || !e.vendor || !e.account) continue
    const vendor = String(e.vendor).toLowerCase(), mail = String(e.account).trim().toLowerCase()
    const use = uses.get(vendor) ?? { at: null, seen: new Set(), current: new Set() }
    use.at = Math.max(use.at ?? -Infinity, time(n.reported_at) ?? -Infinity)
    use.seen.add(mail)
    if (n.current === true) use.current.add(mail)
    uses.set(vendor, use)
  }
  return (vendor, email, { current = false, reportedAt = '' } = {}) => {
    const use = uses.get(vendor), mail = String(email ?? '').trim().toLowerCase()
    const told = time(reportedAt)
    if (!use || told == null || use.at === -Infinity) return { current }
    const newer = use.at >= Math.floor(told / 1000) * 1000 && (use.seen.has(mail) || use.current.size > 0)
    return { current: newer ? use.current.has(mail) : current, judged: true }
  }
}

export function unreportedLogins(roster, node, { list, grok, codex } = {}) {
  if (!rosterOk(roster) || !node) return []
  const find = rosterLookup(roster)
  const inUse = (vendor, rows) => (rows ?? []).filter(a => a?.current === true && a.email && !find(vendor, a.email)?.nodes?.some(n => n?.node === node && n.current === true)).map(a => keyOf(vendor, a.email))
  return [...inUse('claude', list), ...inUse('grok', grok), ...inUse('codex', codex ? [{ email: codex.email, current: true }] : [])]
}

export function rosterQuotaFor(roster, vendor, account, opts = {}) {
  const e = rosterLookup(roster)(vendor, account)
  return e ? rosterQuota(e, opts) : undefined
}

/**
 * 某台設備上某廠牌的帳號（目前給 Gemini 用：它不在各台自己的帳號回報裡，只在列表）。
 * 後台有帶 nodes（20261030100000_acct_reset_times 之後）：只列這台正在用的（current），標使用中——同一個帳號兩台都讀過，只列在用的那台。
 * nodes 是空的（舊後台）：照舊認「哪台讀的」（任一額度窗的 read_node 或 seen_node 是這台），current 一律 false。
 * 回 [{ email, plan, current, quota }]；列表不能用回空陣列
 */
export function rosterAccountsOn(roster, vendor, node, opts = {}) {
  if (!rosterOk(roster) || !node) return []
  const want = String(vendor ?? '').toLowerCase()
  const usingHere = e => Array.isArray(e.nodes) && e.nodes.some(n => n?.node === node && n.current === true)
  const readHere = e => e.seen_node === node || (Array.isArray(e.windows) && e.windows.some(w => w?.read_node === node))
  return roster.accounts
    .filter(e => String(e?.vendor ?? '').toLowerCase() === want && e?.account
      && (Array.isArray(e.nodes) && e.nodes.length ? usingHere(e) : readHere(e)))
    .map(e => ({ email: String(e.account).trim(), plan: planLabel(e.plan), current: usingHere(e), quota: rosterQuota(e, opts) }))
    .sort((a, b) => a.email.localeCompare(b.email))
}

/**
 * 「我的帳號」整區：按廠牌分組列出全部帳號。列表不能用回 null（畫面不顯示這一區）。
 * 回 { title, empty, vendors:[{ key, label, accounts:[{ vendor, account, plan, current, quota }] }] }
 */
export function rosterView(roster, opts = {}) {
  if (!rosterOk(roster)) return null
  const groups = new Map()
  for (const e of roster.accounts) {
    const vendor = String(e?.vendor ?? '').toLowerCase()
    const account = String(e?.account ?? '').trim()
    if (!vendor || !account) continue
    const row = {
      vendor, account, plan: planLabel(e.plan),
      current: Array.isArray(e.nodes) && e.nodes.some(n => n?.current === true),
      currentNodes: [...new Set((Array.isArray(e.nodes) ? e.nodes : []).filter(n => n?.current === true && typeof n.node === 'string' && n.node).map(n => n.node))],
      quota: subLapsedOf(e) ? { ...rosterQuota(e, opts), fiveNote: '' } : rosterQuota(e, opts),
      shared: e.shared === true,
      subLapsed: subLapsedOf(e),
      usedOn: usedOnOf(e, opts),
    }
    groups.set(vendor, [...(groups.get(vendor) ?? []), row])
  }
  for (const key of ROSTER_VENDORS) if (!groups.has(key)) groups.set(key, [])
  const vendors = [...groups.entries()]
    .sort(([a], [b]) => (VENDOR_RANK[a] ?? 9) - (VENDOR_RANK[b] ?? 9) || a.localeCompare(b))
    .map(([key, accounts]) => ({ key, label: VENDOR_NAME[key] ?? key, accounts: [...accounts].sort((x, y) => x.account.localeCompare(y.account)) }))
  return { title: ROSTER_TEXT.title, empty: '', vendors }
}

export const rosterAccountCount = (view, fallback = 0) => (view ? (view.vendors ?? []).reduce((n, v) => n + v.accounts.length, 0) : fallback)

// 某一台讀不到額度的原因（#3196）：後台 nodes[].quota_fail 四選一，各自一句白話（字在 account-quota.mjs 的 QUOTA_LINES）
const QUOTA_FAIL_TEXT = Object.freeze({ timeout: QUOTA_LINES.failTimeout, rate_limited: QUOTA_LINES.failRateLimited, login_expired: QUOTA_LINES.failLoginExpired, unavailable: QUOTA_LINES.failUnavailable })
const QUOTA_FAIL_CODES = Object.keys(QUOTA_FAIL_TEXT)
/** 後台的 quota_fail → 四種之一；沒帶、空字串、不是字串＝這台沒問題（回空字串）；後台之後多一種這邊還不認得的字串，當作「其他」（unavailable），免得有問題卻沒說 */
const quotaFailOf = v => { const s = typeof v === 'string' ? v.trim() : ''; return !s ? '' : QUOTA_FAIL_CODES.includes(s) ? s : 'unavailable' }

/**
 * 這個帳號用在哪幾台：後台 nodes（目前還有在回報它的設備）→ [{ node, label, current }]，使用中的排前面。
 * 後台有帶 reported_at（這台最後回報這個帳號的時間）時，那一格另外帶 reportedAt（毫秒；沒給或解析不了就沒有這個鍵，#8773 雲端列的「幾分鐘前」用它）；
 * 某台回報了額度讀不到（quota_fail）時，那一格另外帶 quotaFail 與 quotaOkAt（最後成功讀到的時間，毫秒；後台沒給或解析不了就沒有這個鍵）；
 * 沒回報問題的台一個鍵都不多，形狀和 #3196 之前逐字相同。
 */
function usedOnOf(e, opts) {
  const label = typeof opts?.nodeLabel === 'function' ? opts.nodeLabel : () => ''
  const seen = new Set()
  const list = []
  for (const n of Array.isArray(e?.nodes) ? e.nodes : []) {
    const node = typeof n?.node === 'string' ? n.node : ''
    if (!node || seen.has(node)) continue
    seen.add(node)
    const fail = quotaFailOf(n.quota_fail)
    const okAt = time(n.quota_ok_at)
    const reportedAt = time(n.reported_at)
    list.push({
      node, label: label(node) || unnamedLabelOf(node), current: n.current === true,
      ...(reportedAt != null ? { reportedAt } : {}),
      ...(fail ? { quotaFail: fail, ...(okAt != null ? { quotaOkAt: okAt } : {}) } : {}),
    })
  }
  return list.sort((a, b) => Number(b.current) - Number(a.current))   // 使用中的排前面，其餘保持後台給的順序（不依語系排，免得不同機器順序不一樣）
}
/** 訂閱已失效（#1646 F，電腦、手機同一份）：卡片頂端標籤與一句下一步。不放續訂鈕（擁有者定） */
export const SUB_LAPSED_TEXT = Object.freeze({
  tag: '訂閱已失效',
  note: '訂閱已停止，額度只剩免費方案。請續訂，或改用其他帳號。',
})

/**
 * 這個帳號的訂閱是不是已失效：後台名單每台設備各回一個 sub_state（'active'／'lapsed'／'unknown'，nodes[] 每格一個）。
 * 只有 Claude 帳號判；至少一台明說 'lapsed'、且沒有任何一台明說 'active'（兩邊說法不同＝不確定，不猜）才算失效。
 * 沒有欄位、不是字串、未知的值一律不算失效，卡片照現況顯示。
 */
export function subLapsedOf(entry) {
  if (String(entry?.vendor ?? '').toLowerCase() !== 'claude' || !Array.isArray(entry?.nodes)) return false
  const states = entry.nodes.map(n => (typeof n?.sub_state === 'string' ? n.sub_state : ''))
  return states.includes('lapsed') && !states.includes('active')
}

export const usedOnText = row => (row?.usedOn ?? []).map(n => (n.current ? `${n.label}（使用中）` : n.label)).join('、')

export const DEVICE_BUTTON_TEXT = { group: '用在哪幾台' }

export const CLOUD_PAIR_VENDORS = Object.freeze(['claude', 'codex', 'grok', 'muse'])
export const ROSTER_VENDORS = Object.freeze(['claude', 'codex', 'gemini', 'grok', 'minimax', 'muse'])
export const ADD_KIND_TITLE = Object.freeze({ pc: '一般設備', agent: '雲端代理' })
export const ADD_BUTTON_TEXT = Object.freeze({ pc: `＋${ADD_KIND_TITLE.pc}`, agent: `＋${ADD_KIND_TITLE.agent}` })
export const ADD_PICK_TEXT = Object.freeze({
  title: label => `新增到${label}`,
  notes: Object.freeze({ pc: '在另一台電腦或手機安裝 ASN，用同一個帳號登入', agent: '讓雲端上的 AI 夥伴加入，成為你的好友' }),
})
export const ACCOUNT_LIST_TEXT = Object.freeze({ empty: '還沒有帳號', emptyPair: '還沒有帳號，按右上角的「＋」新增雲端', add: '＋', addLabel: label => `新增雲端到${label}`, expand: label => `展開${label}帳號`, collapse: label => `收起${label}帳號` })
export const accountAccordionOn = ({ accounts = 0, devices = 0 } = {}) => accounts > 10 || devices > 20
export const CLOUD_SLOT_TEXT = Object.freeze({ title: '雲端', empty: '尚未配對', pair: ADD_BUTTON_TEXT.agent, pairAgain: '再配一個', partners: '加入夥伴', online: '已連線', offline: '已配對，目前離線' })
export const CLOUD_VENDOR_NAME = Object.freeze({ claude: 'Duet', codex: 'dots', gemini: 'Spark', grok: 'Grok Bot', minimax: 'MaxClaw', muse: 'Muse' })
export const cloudTitleOf = vendor => { const name = CLOUD_VENDOR_NAME[String(vendor ?? '').toLowerCase()]; return name ? `${CLOUD_SLOT_TEXT.title} ${name}` : CLOUD_SLOT_TEXT.title }

export function accountCloudSlot(devices, vendor, email, usedOn, opts = {}) {
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const mail = String(email ?? '').trim().toLowerCase()
  const used = new Map((Array.isArray(usedOn) ? usedOn : []).filter(u => u && typeof u.node === 'string' && u.node).map(u => [u.node, u]))
  for (const d of inDevicePageOrder(devices)) {
    if (!d || !d.key || d.cloud !== true || d.removed) continue
    const v = (d.vendors ?? []).find(x => x.key === vendor)
    const has = (v?.accounts ?? []).some(x => String(x.email ?? '').trim().toLowerCase() === mail)
    const u = used.get(d.key)
    if (!has && !u) continue
    const online = d.online === true
    // #8773：離線的雲端夥伴名字後面也要有「幾分鐘前」（跟設備列同一種 ago 寫法）；在線照現有綠點，不多字。
    // 時間用這台最後回報這個帳號的 reportedAt；沒有時間就不顯示，不猜。
    const ageLabel = online ? '' : agoFrom(u?.reportedAt, now)
    return { node: d.key, label: d.label || u?.label || unnamedLabelOf(d.key), online, text: online ? CLOUD_SLOT_TEXT.online : CLOUD_SLOT_TEXT.offline, ...(ageLabel ? { ageLabel } : {}) }
  }
  return null
}

export const DEVICE_ROW_TEXT = Object.freeze({ current: '使用中', switch: '切換', busy: '切換中…', blocked: '不能切換', offline: '離線中', readTip: '額度回報時間' })

/** 設備列的鈕畫成哪種狀態：離線中沿用「不能切換」的虛線淡色（#2111 ⑥）；電腦（asn-button 的 state）與手機（m-dv-dev 的 class）共用 */
export const rowLook = state => (state === 'offline' ? 'blocked' : state)

/** 這台設備算不算離線（#2111 ⑥）：本機永遠在線；其餘看設備樹的在線狀態（isDeviceOnline），或對方 ASN 沒開（設備樹給的 switchHint）。電腦、手機共用 */
export const deviceRowOffline = (d, v) => d?.self !== true && (d?.online === false || Boolean(v?.switchHint))

/** 登入失效（#1960，電腦、手機同一份）：設備列、卡片頂端標籤、額度區、名單上方提示的字都在這裡 */
export const LOGIN_LOST_TEXT = Object.freeze({
  button: '重新登入',
  authButton: '重新授權',
  row: '登入已失效',
  rowElsewhere: '登入已失效，到那台重新登入',   // 現在沒辦法從這裡替那台重新登入（離線、ASN 沒開）：不放鈕，講清楚去哪做
  tag: '登入已失效',
  quota: '額度暫時看不到',
  notice: (who, vendor, email) => `${who}的 ${vendor} 帳號 ${email} 需要重新登入，登入前不能切換到這個帳號。`,
  who: (label, self) => (self ? `這台（${label}）` : label),
})

/** 設備列切不過去時，寫在設備名下方的原因：每種都說清楚、說怎麼辦（#2110；電腦、手機同一份） */
export const DEVICE_BLOCK_REASON = Object.freeze({
  vendor: '這個服務不能切換',
  phone: '手機不能切換帳號',
  offline: 'ASN 尚未開啟',
  incomplete: '這台的登入沒完成，到那台重新登入這個帳號',
  single: '這台只有這一個帳號，沒有別的可以切換',
  unknown: '暫時切不了，請稍後再試',
})

/** 這台設備在這個廠商底下的狀態：{ state: 'current'|'switch'|'blocked', reason }（只看設備樹，不看「切換中」） */
function rowStateOf(d, v, has, vendor, isCurrent, vendors) {
  if (isCurrent) return { state: 'current', reason: '' }
  if (!vendors.includes(vendor)) return { state: 'blocked', reason: DEVICE_BLOCK_REASON.vendor }
  if (!has) return { state: 'blocked', reason: DEVICE_BLOCK_REASON.unknown }   // 還沒收到那台的帳號回報：不知道，不說「沒有」
  if (has.incomplete) return { state: 'blocked', reason: DEVICE_BLOCK_REASON.incomplete }
  if (d.phone || d.kind === '手機') return { state: 'blocked', reason: DEVICE_BLOCK_REASON.phone }
  const count = (v.accounts ?? []).length
  if (d.self) {
    if (vendor === 'grok' && count <= 1) return { state: 'blocked', reason: DEVICE_BLOCK_REASON.single }
    return { state: 'switch', reason: '' }
  }
  if (v.switchable) return { state: 'switch', reason: '' }
  if (v.switchHint) return { state: 'blocked', reason: DEVICE_BLOCK_REASON.offline }
  return { state: 'blocked', reason: count < 2 ? DEVICE_BLOCK_REASON.single : DEVICE_BLOCK_REASON.unknown }
}

/** usedOn 的一格（usedOnOf 的輸出）→ 設備列上額度讀不到的一句：「原因，最後成功讀到是 N 小時前」；沒有問題回空字串，沒有最後成功時間就只寫原因（#3196） */
function quotaNoteOf(u, now) {
  const code = typeof u?.quotaFail === 'string' ? u.quotaFail : ''
  if (!QUOTA_FAIL_CODES.includes(code)) return ''
  const ago = agoFrom(u.quotaOkAt, now)
  return ago ? `${QUOTA_FAIL_TEXT[code]}，${QUOTA_LINES.lastOk} ${ago}` : QUOTA_FAIL_TEXT[code]
}

/**
 * 帳號卡的「用在哪幾台」：一台一列（#2111 ②、#2110、#1858，電腦與手機共用這一個函式）。
 * devices＝設備樹（{ key, label, self, hidden, removed, phone, kind, vendors }）；usedOn＝後台回報的 [{ node, label, current }]；
 * opts.switchingNode＝正在切換的那台（該列顯示「切換中…」）；opts.vendors＝這個平台能切換的服務（預設 Claude、Grok；手機只有 Claude）。
 * 回 [{ node, label, self, current, state: 'current'|'switch'|'busy'|'blocked', reason, quotaNote? }]，使用中的排前面。
 * 不列：設備代號在設備樹找不到的舊紀錄、已隱藏、已永久移除、沒登入這個帳號的設備。
 * 本機以本機帳號庫（設備樹裡本機自己的帳號）為準：它說在用就是「使用中」，不管後台列表怎麼說。
 * 某台回報了額度讀不到（usedOn 那一格有 quotaFail，#3196）：那一列多一個 quotaNote，寫白話原因與最後成功的時間（opts.now＝現在，預設系統時間）；
 * 沒回報問題的台沒有這個鍵；離線中的列不加（不拿舊回報說話）；已經寫了「登入已失效」的列不再重複寫登入過期。
 */
export function accountDeviceRows(devices, vendor, email, usedOn, opts = {}) {
  const mail = String(email ?? '').trim().toLowerCase()
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const used = new Map((Array.isArray(usedOn) ? usedOn : []).filter(u => u && typeof u.node === 'string' && u.node).map(u => [u.node, u]))
  const rows = []
  for (const d of inDevicePageOrder(devices)) {
    if (!d || !d.key || d.hidden || d.removed || d.cloud === true) continue
    const v = (d.vendors ?? []).find(x => x.key === vendor)
    const has = (v?.accounts ?? []).find(x => String(x.email ?? '').trim().toLowerCase() === mail)
    const u = used.get(d.key)
    const unreported = !d.self && !v && Boolean(u)
    const auth = vendor === 'claude' && !has && mail && String(d.authState?.account ?? '').trim().toLowerCase() === mail ? d.authState : null
    const usingByBackend = u?.current === true && !v
    if (!has && !unreported && !usingByBackend && !auth) continue
    const offline = deviceRowOffline(d, v)
    const current = !offline && ((d.self || has?.judged) && has ? has.current === true : u?.current === true || has?.current === true)
    const st = offline ? { state: 'offline', reason: '' } : rowStateOf(d, v ?? { accounts: [] }, has, vendor, current, Array.isArray(opts.vendors) ? opts.vendors : ['claude', 'grok'])
    const busy = st.state !== 'current' && st.state !== 'offline' && [opts.switchingNode ?? []].flat().includes(d.key)
    const label = d.label || u?.label || unnamedLabelOf(d.key)
    const quotaNote = offline ? '' : quotaNoteOf(u, now)
    if (auth) {
      const kind = v?.relogin?.kind === 'local' || v?.relogin?.kind === 'remote' ? v.relogin.kind : ''
      rows.push({ node: d.key, label, self: d.self === true, current: false, relogin: kind, state: kind ? 'relogin' : 'expired', look: kind ? 'relogin' : 'expired', reason: '', authState: auth })
      continue
    }
    if (vendor === 'claude' && has?.loginFailed === true) {
      const kind = v?.relogin?.kind === 'local' || v?.relogin?.kind === 'remote' ? v.relogin.kind : ''
      const note = u?.quotaFail === 'login_expired' ? '' : quotaNote
      const hasAuth = has.authState
      if (hasAuth?.phase === 'pending') {
        rows.push({ node: d.key, label, self: d.self === true, current, relogin: kind, state: 'relogin', look: 'relogin', reason: '', authState: hasAuth })
        continue
      }
      rows.push({ node: d.key, label, self: d.self === true, current, loginFailed: true, relogin: kind, state: kind ? 'relogin' : 'expired', look: kind ? 'relogin' : 'expired', reason: kind ? LOGIN_LOST_TEXT.row : LOGIN_LOST_TEXT.rowElsewhere, ...(note ? { quotaNote: note } : {}), ...(hasAuth ? { authState: hasAuth } : {}) })
      continue
    }
    const state = busy ? 'busy' : st.state
    rows.push({ node: d.key, label, self: d.self === true, current, state, look: rowLook(state), reason: busy ? '' : st.reason, ...(quotaNote ? { quotaNote } : {}) })
  }
  return rows   // 順序＝「設備」頁的順序（這台第一，其餘照設備頁），每張帳號卡一致；使用中的不再排前面（#2111 ⑥）
}

/** 設備細部頁那一列（#2557）：這台的 Claude 登入失效時給 { relogin, reason, account }，沒失效是 null。能不能從這裡重新登入看設備樹算好的入口 */
export function deviceLoginLost(device) {
  const v = (device?.vendors ?? []).find(x => x.key === 'claude')
  const lost = (v?.accounts ?? []).filter(a => a?.loginFailed === true)
  if (v?.state !== STATE.LOGIN_FAILED && !lost.length) return null
  const relogin = v?.relogin?.kind === 'remote'
  const account = String((lost.find(a => a.current) ?? lost[0])?.email ?? '')
  return { relogin, reason: relogin ? LOGIN_LOST_TEXT.row : LOGIN_LOST_TEXT.rowElsewhere, account }
}

/**
 * 那台電腦現在的 Claude 登入有沒有失效（#2730，手機通知分頁底部的去處列用）：
 * true＝有帳號登入失效；false＝已回報 Claude 帳號、都沒失效；undefined＝不知道（設備樹沒有那台、還沒收到回報、或沒有任何帳號）。
 */
export function claudeLoginLostOf(devices, node) {
  const d = (Array.isArray(devices) ? devices : []).find(x => x && x.key === node)
  const v = (d?.vendors ?? []).find(x => x.key === 'claude')
  const accounts = Array.isArray(v?.accounts) ? v.accounts : []
  if (!v || v.reported !== true || !accounts.length) return undefined   // 沒帳號＝登出或還沒回報，不能說「已恢復」
  return accounts.some(a => a?.loginFailed === true)
}

/**
 * 同一個問題（那台電腦現在的 Claude 登入有沒有失效，#2730），改問後台帳號列表：手機剛開啟時設備樹還沒讀到別台的帳號回報，
 * 帳號列表啟動時就讀了，設備樹的帳號回報卻只在開著「設備與帳號」頁時才更新，所以兩邊要一起看（見 claudeLoginLostEither）。回傳值的意思同 claudeLoginLostOf。
 * roster＝後台帳號列表（見檔頭，可為 null）；回 true＝這台有 Claude 帳號登入失效；false＝列表裡有這台的 Claude 帳號、都沒失效；
 * undefined＝不知道（列表不能用，或列表裡沒有這台的 Claude 帳號——沒有資料就不能說「已恢復」）。
 */
export function claudeLoginLostFromRoster(roster, node) {
  if (!rosterOk(roster) || !node) return undefined
  const mine = roster.accounts
    .filter(e => String(e?.vendor ?? '').toLowerCase() === 'claude' && Array.isArray(e.nodes))
    .flatMap(e => e.nodes.filter(n => n && n.node === node))
  if (!mine.length) return undefined
  return mine.some(n => n.login_failed === true)
}

export function claudeQuotaOutFromRoster(roster, node, { since = 0, now = Date.now() } = {}) {
  if (!rosterOk(roster) || !node) return undefined
  const entry = roster.accounts.find(e => String(e?.vendor ?? '').toLowerCase() === 'claude' && Array.isArray(e.nodes) && e.nodes.some(n => n?.node === node && n.current === true))
  const wins = cleanWindows(entry)
  if (!wins.length) return undefined
  if (quotaStateOf(entry, { now }).window) return true
  if (zeroWithoutReset(wins)) return undefined
  const resetSince = w => w.reset != null && w.reset > since && w.reset <= now
  return wins.every(w => w.read > since || resetSince(w)) ? false : undefined
}

/**
 * 通知去處列問「那台電腦現在的 Claude 登入有沒有失效」的唯一出口（#2730）：設備樹（claudeLoginLostOf）與後台帳號列表（claudeLoginLostFromRoster）兩個來源一起看。
 * 設備樹的帳號回報只在使用者開著「設備與帳號」頁時才更新，離開後會停在舊值；帳號列表進通知分頁時會重讀。所以不能以任何一邊為準：
 * 任何一邊說失效（true）就是 true（不能讓舊的「正常」把真的失效藏掉）；都沒說失效時，任何一邊說已恢復（false）才是 false；兩邊都不知道（undefined）才是 undefined。
 * 回傳值的意思同 claudeLoginLostOf：true＝失效、false＝已回報且正常、undefined＝不知道。
 */
export function claudeLoginLostEither(devices, roster, node) {
  const fromTree = claudeLoginLostOf(devices, node)
  const fromRoster = claudeLoginLostFromRoster(roster, node)
  if (fromTree === true || fromRoster === true) return true
  if (fromTree === false || fromRoster === false) return false
  return undefined
}

/** 這個帳號有沒有哪一台登入失效（卡片頂端標籤、額度區改寫「額度暫時看不到」都看這一個） */
export const accountLoginLost = rows => Array.isArray(rows) && rows.some(r => r?.loginFailed === true)

/**
 * 帳號名單上方的提示（#1960）：每個失效的「設備＋帳號」一行，寫明是哪台、哪家的帳號。提示本身不放鈕，鈕在那一列。
 * sections＝[{ key, label, accounts:[{ account }] }]（廠牌分組）；rowsOf(vendorKey, account)＝該帳號的設備列（accountDeviceRows 的結果）。
 * 回 [{ key, text }]
 */
export function loginLostNotices(sections, rowsOf) {
  const out = []
  for (const sec of Array.isArray(sections) ? sections : []) {
    for (const a of sec?.accounts ?? []) {
      for (const r of rowsOf(sec.key, a) ?? []) {
        if (r?.loginFailed !== true) continue
        out.push({ key: `${sec.key}|${a.account}|${r.node}`, text: LOGIN_LOST_TEXT.notice(LOGIN_LOST_TEXT.who(r.label, r.self), sec.label, a.account) })
      }
    }
  }
  return out
}

/** 卡片頂端的「使用中」：以設備列為準（列表裡沒有任何設備時才退回後台說的），兩邊不會互相矛盾（#2110） */
export const accountInUse = (rows, backendCurrent) => (Array.isArray(rows) && rows.length ? rows.some(r => r.current) : backendCurrent === true)

/**
 * 向後台讀一次列表。call：() => Promise（電腦走出口 makeAccountsApi().roster、手機走 mobileAccountApi.roster；指令名都在 lib/core/tauri.mjs，#2106 ⑭）。
 * 讀不到（後台沒部署 404、沒登入、forbidden、格式不對）時回 prev（上一次讀成功的列表，照它自己的「N 小時前」顯示），
 * 網路短斷不會在新舊數字間跳；從沒讀成功過（prev 是 null）才回 null，畫面退回各設備自己回報的數字。只在 console 記一筆，不報錯給使用者。
 */
export async function fetchRoster(call, log = (...a) => console.info(...a), prev = null) {
  const keep = rosterOk(prev) ? prev : null
  const why = keep ? '沿用上一次讀到的列表' : '改用各設備自己回報的額度'
  try {
    const v = await call()
    if (rosterOk(v)) return v
    log(`[帳號列表] 後台沒有回列表，${why}`, v?.error ?? '')
  } catch (e) {
    log(`[帳號列表] 讀不到，${why}`, typeof e === 'string' ? e : e?.message ?? String(e))
  }
  return keep
}
