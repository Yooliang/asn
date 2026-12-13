// 各設備的 ASN 在線狀態與版本（名單每個節點帶的 asn 列）。純函式，node 與瀏覽器都能跑。
// 後台只回 3 分鐘內有回報的 ASN 視窗；這裡再擋一次格式（外部資料）。之後聽歌狀態會接在同一欄。

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(-[0-9A-Za-z.]{1,16})?$/
import { isCloudAgentNode } from '../roster/roster.mjs'
import { STATUS_LABEL as LABEL } from '../partner/partner-status.mjs'   // 狀態字取自唯一的對照表（#2441）

// 名單 members → { 節點: [{ window_name, version, status, psm }] }；格式不對的列丟掉，沒有 asn 的節點不列
export function asnByNode(members) {
  const out = {}
  for (const m of Array.isArray(members) ? members : []) {
    if (!m || typeof m.id !== 'string' || !Array.isArray(m.asn)) continue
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

// 在線的雲端代理節點（#3147）：雲端代理沒有電腦版 ASN、不會有 asn 列，夥伴沒帶編號時也沒有夥伴列，設備在線只能看名單成員自己的 online。
// 另外放一份節點清單、不塞進上面那張 asn 表：那張還用來判斷 ASN 程式有沒有開、能不能更新。一般電腦不看成員的 online（#2161 的在線規則不動）
export const cloudOnlineNodes = members => (Array.isArray(members) ? members : []).filter(m => typeof m?.id === 'string' && isCloudAgentNode(m) && m.online === true).map(m => m.id)

export const isCloudAgentDevice = (node, friends, cloudOnline = []) => cloudOnline.includes(node) || (friends ?? []).some(f => f.node === node && f.cloudNode === true)

// 版本比大小：只比 x.y.z 三段數字（預發布字尾不比）；a 比 b 舊回 -1、相同 0、較新 1；格式不對回 0（不亂提示）
export function compareVersion(a, b) {
  if (!VERSION.test(String(a)) || !VERSION.test(String(b))) return 0
  const n = v => v.split('-')[0].split('.').map(Number)
  const [x, y] = [n(a), n(b)]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  return 0
}

export const ACTIVE_DEVICE_MS = 5 * 24 * 60 * 60 * 1000

export function activeVersionFloor(devices, now = Date.now()) {
  let version = '', known = 0, unknown = 0
  for (const d of Array.isArray(devices) ? devices : []) {
    if (!d || d.removed || d.cloud === true) continue
    const seenMs = Number(d.seenMs) || 0
    if (!d.online && !(seenMs > 0 && now - seenMs <= ACTIVE_DEVICE_MS)) continue
    if (typeof d.asnVersion === 'string' && VERSION.test(d.asnVersion)) {
      known++
      if (!version || compareVersion(d.asnVersion, version) < 0) version = d.asnVersion
    } else unknown++
  }
  return { version, known, unknown, active: known + unknown }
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
