// 各設備的 ASN 在線狀態與版本（名單每個節點帶的 asn 列）。純函式，node 與瀏覽器都能跑。
// 後台只回 5 分鐘內有回報的 ASN 視窗；這裡再擋一次格式（外部資料）。之後聽歌狀態會接在同一欄。

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(-[0-9A-Za-z.]{1,16})?$/
import { isCloudAgentNode } from '../roster/roster.mjs'
import { STATUS_LABEL as LABEL } from '../partner/partner-status.mjs'

export function asnByNode(members) {
  const out = {}
  for (const m of Array.isArray(members) ? members : []) {
    if (!m || typeof m.id !== 'string' || !Array.isArray(m.asn) || isCloudAgentNode(m)) continue
    const rows = []
    for (const a of m.asn) {
      if (!a || typeof a.window_name !== 'string' || !a.window_name || typeof a.version !== 'string' || !VERSION.test(a.version)) continue
      const status = a.status === 'busy' || a.status === 'away' ? a.status : 'online'
      rows.push({ window_name: a.window_name, version: a.version, status, psm: typeof a.psm === 'string' ? a.psm : '' })
    }
    if (rows.length) out[m.id] = rows
  }
  return out
}

const CLOUD_KINDS = ['cloud-agent-node', 'cloud-agent-python', 'muse']
const UPDATE_STATES = ['current', 'available']
export function cloudStateByNode(members) {
  const out = {}
  for (const m of Array.isArray(members) ? members : []) {
    if (!m || typeof m.id !== 'string' || !Array.isArray(m.asn) || !isCloudAgentNode(m)) continue
    const rows = m.asn.filter(a => a && typeof a.version === 'string' && VERSION.test(a.version))
    const last = rows.reduce((best, a) => (!best || String(a.updated_at ?? '') > String(best.updated_at ?? '') ? a : best), null)
    if (!last) continue
    const kind = CLOUD_KINDS.includes(last.kind) ? last.kind : '', updateState = UPDATE_STATES.includes(last.update_state) ? last.update_state : ''
    if (kind || updateState) out[m.id] = { kind, updateState }
  }
  return out
}

export function asnLastByNode(members) {
  const out = {}
  for (const m of Array.isArray(members) ? members : []) {
    if (!m || typeof m.id !== 'string' || !m.asn_last || typeof m.asn_last.version !== 'string' || !VERSION.test(m.asn_last.version)) continue
    out[m.id] = { version: m.asn_last.version, updatedAt: typeof m.asn_last.updated_at === 'string' ? m.asn_last.updated_at : '' }
  }
  return out
}

export const markOnTask = (friends, members) => {
  const nodes = new Set((Array.isArray(members) ? members : []).filter(m => isCloudAgentNode(m) && m.resident === false).map(m => m.id))
  for (const f of friends) f.onTask = nodes.has(f.node)
  return friends
}

export const cloudOnlineNodes = members => (Array.isArray(members) ? members : []).filter(m => typeof m?.id === 'string' && isCloudAgentNode(m) && m.online === true).map(m => m.id)

export const isCloudAgentDevice = (node, friends, cloudOnline = []) => cloudOnline.includes(node) || (friends ?? []).some(f => f.node === node && f.cloudNode === true)
export const isCloudWithoutLaunchItems = (node, friends, cloudOnline, launcher) => isCloudAgentDevice(node, friends, cloudOnline) && !(Array.isArray(launcher?.profiles) && launcher.profiles.length > 0)

export function compareVersion(a, b) {
  if (!VERSION.test(String(a)) || !VERSION.test(String(b))) return 0
  const n = v => v.split('-')[0].split('.').map(Number)
  const [x, y] = [n(a), n(b)]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  return 0
}

// 設備分組標題旁的標記：{ status, version, tip }；那台沒有在線的 ASN 回傳 null。
// 一台設備有多個 ASN 視窗時，狀態取最「在線」的（線上 > 忙碌 > 暫離）、版本取最新的。要不要標「有新版」看 lib/update/remote-update.mjs。
export function deviceAsn(rows) {
  if (!Array.isArray(rows) || !rows.length) return null
  const rank = s => ({ online: 0, busy: 1, away: 2 })[s] ?? 3
  const status = rows.map(r => r.status).sort((a, b) => rank(a) - rank(b))[0]
  const version = rows.map(r => r.version).sort((a, b) => compareVersion(b, a))[0]
  return { status, version, tip: `ASN ${version} ${LABEL[status]}` }
}
