import { statusOfRow } from '../partner/partner-line.mjs'
import { hueOf, initial, plain } from '../chat/text.mjs'
import { unnamedLabelOf } from '../device/device-known.mjs'
import { pctOf } from '../account/context-usage.mjs'
import { localStart } from './start-time.mjs'
import { isLegacyNoticeName, isMergedAway, isNoticeFriend } from '../notice/notice.mjs'
import { AWAITING_STATUS, awaitingName, isAwaitingEntry } from '../partner/awaiting.mjs'
import { LIVE_SCREEN_STATUSES, STATUS_NOTE, screenStatusOf } from '../partner/partner-status.mjs'
import { hasStateSource, liveScreenOf } from '../partner/partner-state.mjs'
import { friendId, isPartnerId, procFriendId, procPidOf } from '../partner-id.mjs'
import { byName } from '../core/value.mjs'

const MOD_STATES = new Set(['installed', 'removed', 'no_claude', 'failed', 'update_failed', 'checking'])
export function modOf(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || !MOD_STATES.has(m.state)) return null
  return {
    state: m.state,
    version: typeof m.version === 'string' ? m.version.slice(0, 32) : '',
    reason: typeof m.reason === 'string' ? m.reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) : '',
  }
}

const usageNum = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
const firstNum = (...vs) => { for (const v of vs) { const n = usageNum(v); if (n !== null) return n } return null }
export const activeAtOf = v => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) && t > 0 ? t : null }
export function usageOf(raw, at = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const tk = raw.tokens && typeof raw.tokens === 'object' ? raw.tokens : null
  const here = firstNum(raw.here, tk?.here), before = firstNum(raw.before, tk?.before)
  const total = firstNum(raw.total, tk?.total) ?? (here !== null || before !== null ? (here ?? 0) + (before ?? 0) : null)
  const tokens = total === null ? null : { total, here, before, sub: firstNum(raw.sub, tk?.sub), cacheRead: firstNum(raw.cache_read, tk?.cache_read) }
  const compact = usageNum(raw.compact)
  if (compact === null && !tokens) return null
  const compactFields = 'compact' in raw || 'compact_limit' in raw ? { compact, compactLimit: usageNum(raw.compact_limit) } : {}
  return {
    has: true, account: null, ctxPct: null, ...compactFields, tokens,
    ageSec: usageNum(raw.age_s ?? raw.age_sec), ageAt: at, device: typeof raw.device === 'string' ? raw.device.trim().slice(0, 60) : '',
    login: ['plan', 'key'].includes(raw.login) ? raw.login : null,
    calc: 'idle', calcError: '',
    firstAt: activeAtOf(raw.first_at), sinceAt: activeAtOf(raw.since_at), sinceTotal: usageNum(raw.since_total),
    customConfig: typeof raw.custom_config === 'boolean' ? raw.custom_config : null,
  }
}
/**
 * 「設備」層級的在線狀態（#1830）：這台設備上有沒有任何條目在名單裡。buildFriends 對在線條目只會給出這幾種
 * （statusOf／等待認出的條目 awaiting／程序條目 running）。白名單：offline、通知對話的 none、空值、不認得的值一律不算在線。
 * 注意：stopped（內建通道的工作者被關閉）也算在線——節點還有心跳，設備是活的。
 * 所以只能用來判斷「設備在不在線」（設備在線、自動隱藏、永久移除自動解除、開新夥伴的設備清單）；
 * **不能**拿來判斷「這個夥伴能不能收信、能不能叫醒」（stopped 的夥伴收不到信）。
 */
export const DEVICE_LIVE_STATUSES = LIVE_SCREEN_STATUSES   // 清單來自 partner-status.mjs 的唯一對照表（要重新登入、額度用完、狀態不明的夥伴所在的設備一樣是活的）
export const isDeviceLiveStatus = s => DEVICE_LIVE_STATUSES.includes(s)

// 本機程序掃描的條目是暫時性的顯示（程式結束就該消失），不是會留下往來的好友：
// 名單標 kind＝process 的，以及舊版掃描條目的名字格式（「引擎 #pid」「引擎 · 供應商 #pid」，可帶（前景）／（背景））
export const PROCESS_NAME_RE = /^[A-Za-z0-9._-]+(?: · [A-Za-z0-9._-]+)? #\d+(?:（[^）]*）)?$/
export const isProcessName = name => PROCESS_NAME_RE.test(String(name ?? ''))
// 收發室自己（名字結尾「收發室」）不當好友
export const isRelayRoom = name => isLegacyNoticeName(name)   // 也含系統通知的固定寄件人「ASN 通知」

// 「ASN 程式本身」的視窗（名單回報 engine＝asn，代表某台設備上的 ASN，不是 AI）：名單上的好友項目一律隱藏。
// 設備分組、設備頁籤、遠端更新都以設備為單位，不受影響；往來記錄與好友資料照常保留，只是各處顯示的清單都不列它、也不算進人數與未讀。
export const isAsnWindow = f => String(f?.engine ?? '').trim().toLowerCase() === 'asn'

// 雲端代理節點（#2867、#3408）：後台用邀請建立雲端代理時，把節點種類明確寫成 cloud，machine 也照寫「雲端代理」給舊版備援
// （supabase/migrations/20261212120000_node_kind_cloud.sql；設定頁「雲端代理」區塊邀請的就是這種）。名單成員本來就帶種類與 machine，
// 這裡轉成夥伴資料的 cloudNode；設備的「雲端」標示靠它認，因為雲端代理回報的引擎各家自己設（Claude 雲端是 claude、Grok 雲端是 agent），
// 光看引擎分不出它和自己的機器（虛擬機、無視窗主機的引擎也是 claude）。在線與離線的夥伴列都帶（名單的離線成員同樣帶節點的種類與 machine）
export const CLOUD_AGENT_MACHINE = '雲端代理'
export const isCloudAgentNode = m => m?.kind === 'cloud' || m?.machine === CLOUD_AGENT_MACHINE   // 種類優先、machine 過渡備援；只認完全相等
// 名單每次都重新告訴我們這個節點是不是雲端代理：舊列帶的 cloudNode 不能留到新列上（節點後來不是雲端代理了，就不該殘留）
export const withoutCloudNode = ({ cloudNode, ...rest } = {}) => rest
// 「通知」對話與已併進它的舊「○○收發室」列也不在一般名單裡（通知對話另外固定排在最上面）
export const withoutAsn = friends => (Array.isArray(friends) ? friends : []).filter(f => !isAsnWindow(f) && !isNoticeFriend(f) && !isMergedAway(f))
// 寄給 ASN 程式本身的信不期待回信（它不是 AI）：寄信一律 expects_reply＝false，畫面也不顯示「等對方回信」提示。
export const expectsReplyTo = f => !isAsnWindow(f)
export const showsWaiting = f => Boolean(f?.waiting) && !isAsnWindow(f)

// 後端回報的視窗狀態 → 介面狀態（isProc＝本機程序條目：只顯示、不能收信，不分狀態一律 running＝「執行中・僅顯示」、灰點，不用代表可寄信的綠點）。
// 對照表在 partner-status.mjs（唯一一份）：忙碌、暫離、已停止、要重新登入、額度用完；沒帶狀態＝線上；不認得的＝狀態不明（不再當成線上）。不在名單＝離線（由 mergeFriends 決定）
export function statusOf(raw, isProc = false) {
  if (isProc) return 'running'
  return screenStatusOf(raw)
}

export const cleanPsm = (psm, node) => { const s = String(psm ?? ''); return s === node ? '' : s.replace(/^[^／]*／/, '') }

export function psmOf(a, status = '') {
  const cwd = a?.cwd_label ? String(a.cwd_label) : ''
  const said = typeof a?.detail === 'string' ? localStart(a.detail.replace(/\s+/g, ' ').trim().slice(0, 80)) : ''
  const d = said && said === STATUS_NOTE[status] && hasStateSource(a) ? '' : said
  return cwd && d ? `${cwd}・${d}` : cwd || d
}

// 本機程序掃描出來的條目（kind＝process）名字長這樣「grok #1234（前景）」「codex #14（背景）」：括號裡的前景／背景是掃描程式加的，
// 名字本身（含括號）仍是這個條目的鍵（接手、操作都用它），所以只有顯示名拿掉括號。
// 括號裡的（背景）是掃描程式依命令列（-p／exec／headless／rpc＝無人在前面操作）猜的，不是「視窗有沒有隱藏」，所以不拿它當畫面上的前景／背景（#270）。
export const PROC_PLACE_RE = /（(前景|背景)）\s*$/
// 是不是本機程序條目，只有這一支：後台原始列看 kind，整理過的好友列看 entryKind（那裡的 kind 是電腦的種類）
export const isProcessEntry = f => String(f?.entryKind ?? '').trim().toLowerCase() === 'process' || String(f?.kind ?? '').trim().toLowerCase() === 'process'
export const procDisplayName = name => String(name ?? '').replace(PROC_PLACE_RE, '').trim()

export const HIDDEN_NOTE = '背景運行'
export function hiddenPsm(a, status = '') {
  const base = [psmOf(a, status), modelNote(a)].filter(Boolean).join('・')
  if (a?.hidden !== true) return base
  return base ? `${base}・${HIDDEN_NOTE}` : HIDDEN_NOTE
}

const PI_MODEL_RE = /^[\w.\-/\[\]:@+]{1,100}$/
const SERVICE_MODEL_MAX = 60
const serviceModel = m => [...m.replace(/[<>&"'`\p{C}\p{Z}]+/gu, ' ').trim()].slice(0, SERVICE_MODEL_MAX).join('').trim()
export function modelNote(a) {
  const engine = String(a?.engine ?? '').trim().toLowerCase()
  const m = typeof a?.model === 'string' ? a.model.trim() : ''
  if (engine === 'service') return serviceModel(m)
  return engine === 'pi' && PI_MODEL_RE.test(m) ? `Pi ${m}` : ''
}

export function buildFriends(members, { selfNode, selfName, now = Date.now() } = {}, skipped = [], skippedOffline = []) {
  const out = []
  const livePids = new Set()
  for (const m of Array.isArray(members) ? members : []) for (const a of Array.isArray(m?.agents) ? m.agents : []) if (a && a.online !== false && isPartnerId(a.partner_id)) livePids.add(a.partner_id)
  const pidDone = new Set()
  for (const m of Array.isArray(members) ? members : []) {
    if (!m || typeof m.id !== 'string') continue
    // 在線的 agents ＋ 離線但 30 天內出現過的 offline_agents（#167；舊後台沒有後者）。離線的一律 offline，同名以在線為準
    // ＋已封存而且視窗關了的 archived_agents（#2852；另外一欄，只讀前兩欄的舊版和 asn-cli 不會把它們當一般夥伴）
    const seen = new Set()
    const rows = [
      ...(Array.isArray(m.agents) ? m.agents : []).map(a => [a, false]),
      ...(Array.isArray(m.offline_agents) ? m.offline_agents : []).map(a => [a, true]),
      ...(Array.isArray(m.archived_agents) ? m.archived_agents : []).map(a => [a && { ...a, archived: true }, true]),
    ]
    for (const [a, off] of rows) {
      if (!a || typeof a.name !== 'string' || !a.name) continue
      if (isRelayRoom(a.name)) continue
      if (m.id === selfNode && a.name === selfName) continue
      if (off && (isProcessEntry(a) || isProcessName(a.name))) continue   // 程序條目消失就消失：不進離線列（含舊版留下、沒標 kind 的殘影）
      const pid = isPartnerId(a.partner_id) ? a.partner_id : ''
      const isOff = off || a.online === false
      const id = pid ? friendId(m.id, pid) : isProcessEntry(a) || isProcessName(a.name) ? procFriendId(m.id, procPidOf(a.name)) : ''
      if (!id) { (isOff ? skippedOffline : skipped).push({ node: m.id, name: a.name }); continue }   // 沒有代號：不列成好友（不拿名字當鍵）；在線與離線分開記，呼叫端各自留記錄（離線的不能無聲消失，#2729）
      if (seen.has(id)) continue
      if (pid && (isOff ? livePids.has(pid) : pidDone.has(pid))) continue
      if (pid && !isOff) pidDone.add(pid)
      seen.add(id)
      const aw = !(isOff || a.online === false) && isAwaitingEntry(a) ? awaitingName(a.name) : ''
      const live = isOff ? null : liveScreenOf(a, now)
      const status = isOff ? 'offline' : aw ? AWAITING_STATUS : isProcessEntry(a) ? statusOf(a.status, true) : live.status
      out.push({
        id, node: m.id, device: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : '', agent: a.name, nick: aw || (isProcessEntry(a) ? procDisplayName(a.name) || a.name : a.name),
        psm: aw ? '' : hiddenPsm(a, status), contextPct: isOff || a.online === false ? null : pctOf(a.context_pct), contextUsed: isOff || a.online === false ? null : usageNum(a.context_used), contextLimit: isOff || a.online === false ? null : usageNum(a.context_limit),
        modLoaded: isOff || a.online === false || typeof a.mod_loaded !== 'boolean' ? null : a.mod_loaded,
        elevated: !(isOff || a.online === false) && a.elevated === true,
        activeAt: activeAtOf(a.last_active_at),
        deviceMod: modOf(m.claude_mod),
        onRoster: true, engine: a.engine ?? null, ...(typeof a.model === 'string' && a.model.trim() ? { model: a.model.trim() } : {}), ...(a.receivable === false ? { receivable: false } : {}), entryKind: typeof a.kind === 'string' && a.kind ? a.kind : null, kind: typeof m.kind === 'string' && m.kind ? m.kind : null, status,
        ...(isCloudAgentNode(m) ? { cloudNode: true } : {}),
        ...(aw ? { awaiting: true, awaitName: aw } : {}),
        needsInput: live?.needsInput === true,
        folder: typeof a.cwd_label === 'string' ? a.cwd_label : '',
        ...statusOfRow(a),
        ...(live && hasStateSource(a) ? { stateEntry: { partner_id: pid, state_source: a.state_source, detail: a.detail ?? null } } : {}),
        usage: usageOf(a.usage),
        archived: a.archived === true,
        ...(pid ? { partnerId: pid } : {}),
      })
    }
  }
  return out
}

// 後台每台電腦帶的「已封存的鍵」（archived_keys：夥伴代號）→ 一個集合。舊後台沒有＝空集合；舊格式（n:節點/名字）的鍵不認。
// 名單上沒有的夥伴（早已離線超過期限、本機存檔裡有往來記錄的舊好友）靠它判斷有沒有封存：封存的不回一般名單，也不算進「已封存」（listed）。
export function archivedKeysOf(members) {
  const out = new Set()
  for (const m of Array.isArray(members) ? members : []) for (const k of Array.isArray(m?.archived_keys) ? m.archived_keys : []) if (isPartnerId(k)) out.add(k)
  return out
}
export const isKeyArchived = (keys, f) => Boolean(keys && keys.size && f?.partnerId && keys.has(f.partnerId))

export function mergeFriends(known, live, archivedKeys = new Set()) {
  const map = new Map()
  for (const { stateEntry, ...k } of known) map.set(k.id, { ...k, status: 'offline', archived: false, listed: false })
  for (const l of live) map.set(l.id, { ...withoutCloudNode(map.get(l.id) ?? {}), ...l, listed: true })
  return [...map.values()].map(f => ({ ...f, archived: f.archived === true || isKeyArchived(archivedKeys, f), hue: hueOf(f.id), dp: initial(f.nick) }))
    .sort((a, b) => byName(a.nick, b.nick))
}

export function groupByDevice(friends, { selfNode, match = () => true } = {}) {
  const groups = new Map(), noName = new Set()
  for (const f of friends) {
    if (!match(f)) continue
    const key = f.node ?? ''
    if (!groups.has(key)) { if (!f.device) noName.add(key); groups.set(key, { key, label: f.device || unnamedLabelOf(key, { friends: [f] }), items: [] }) }
    const g = groups.get(key)
    if (f.device && noName.has(key)) { g.label = f.device; noName.delete(key) }
    g.items.push(f)
  }
  const rank = s => (s === 'offline' ? 1 : 0)
  for (const g of groups.values()) g.items.sort((a, b) => rank(a.status) - rank(b.status) || byName(a.nick, b.nick))
  return [...groups.values()].sort((a, b) => (b.key === selfNode) - (a.key === selfNode) || byName(a.label, b.label))
}

export function markTwins(friends, deviceOf) {
  const rows = friends.filter(f => !isNoticeFriend(f) && !isMergedAway(f) && !isAsnWindow(f) && f.archived !== true)
  const nameOf = f => plain(f.nick).trim()
  const nodes = new Map()
  for (const f of rows) nodes.set(nameOf(f), (nodes.get(nameOf(f)) ?? new Set()).add(f.node))
  for (const f of friends) delete f.twinDevice
  for (const f of rows) if (nodes.get(nameOf(f)).size > 1) f.twinDevice = deviceOf(f.node) || unnamedLabelOf(f.node, { friends })
}
