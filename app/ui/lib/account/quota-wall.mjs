import { plain } from '../chat/text.mjs'
import { RING_LOW_BELOW, RING_WARN_BELOW, arcOf, quotaWallView } from './quota-ring.mjs'

export const QUOTA_WALL_TEXT = Object.freeze({
  group: '額度牆',
  drawerTitle: '使用這個帳號的夥伴',
  noPartners: '目前沒有夥伴在用這個帳號',
  close: '關閉',
  remain: pct => `剩餘 ${pct}%`,
  on: label => `（${label}）`,
  legend: Object.freeze([
    Object.freeze({ level: 'ok', name: '充足', range: `${RING_WARN_BELOW}% 以上` }),
    Object.freeze({ level: 'mid', name: '偏低', range: `${RING_LOW_BELOW}～${RING_WARN_BELOW}%` }),
    Object.freeze({ level: 'low', name: '快用完', range: `不到 ${RING_LOW_BELOW}%` }),
  ]),
})

export const wallCellKey = (vendor, account) => `${vendor}|${account}`

export function quotaWallCells(vendors, { loginLostOf = () => false } = {}) {
  return (Array.isArray(vendors) ? vendors : []).flatMap(v => (v.accounts ?? []).map(a => {
    const view = quotaWallView(a.quota, { loginLost: loginLostOf(v.key, a) === true, subLapsed: a.subLapsed === true })
    const ring = view.kind === 'ring'
    return {
      key: wallCellKey(v.key, a.account), vendor: v.key, vendorLabel: v.label, account: a.account,
      kind: view.kind, stale: view.stale, pct: ring ? view.ring.pct : null, level: ring ? view.ring.level : '',
      arc: ring && view.ring.pct > 0 ? arcOf(view.ring.pct) : '',
      aria: ring ? `${v.label} ${a.account} ${QUOTA_WALL_TEXT.remain(view.ring.pct)}` : `${v.label} ${a.account}`,
    }
  }))
}

const engineOf = f => String(f?.engine ?? '').trim().toLowerCase() || 'claude'
const reachable = d => Boolean(d) && (d.self === true || d.online !== false)

// muse／minimax／gemini 的帳號名單沒有節點回報（account-roster 對這三家免判「沒有設備在回報」），
// currentNodes 永遠是空的，照節點找夥伴永遠找不到（#6338）。這三家在該廠商只有一個帳號時沒有
// 歸屬歧義，改列各設備上引擎相符的夥伴；同廠商多個帳號時分不出誰用哪個，維持不列。
const NO_NODE_VENDORS = new Set(['muse', 'minimax', 'gemini'])

export function accountPartners(vendors, cell, devices) {
  const group = (Array.isArray(vendors) ? vendors : []).find(v => v.key === cell?.vendor)
  const mine = group?.accounts?.find(a => a.account === cell.account)
  if (!mine) return []
  const byEngineOnly = NO_NODE_VENDORS.has(cell.vendor) && !(mine.currentNodes ?? []).length && group.accounts.length === 1
  const out = []
  const seen = new Set()
  for (const d of Array.isArray(devices) ? devices : []) {
    if (!reachable(d) || !Array.isArray(d.buddies)) continue
    if (!byEngineOnly && !(mine.currentNodes ?? []).includes(d.key)) continue
    if (!byEngineOnly && group.accounts.filter(a => (a.currentNodes ?? []).includes(d.key)).length !== 1) continue
    for (const f of d.buddies) {
      if (!f?.id || seen.has(f.id) || engineOf(f) !== cell.vendor) continue
      seen.add(f.id)
      out.push({ id: f.id, name: plain(f.nick), device: d.label ?? '' })
    }
  }
  return out
}
