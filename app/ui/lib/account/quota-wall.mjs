import { plain } from '../chat/text.mjs'
import { NO_NODE_VENDORS } from './account-roster.mjs'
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

const mailOf = v => String(v ?? '').trim().toLowerCase()

function reportedAccounts(d, vendor) {
  const list = (d.vendors ?? []).find(x => x.key === vendor)?.accounts ?? []
  const mails = [...new Set(list.map(a => mailOf(a?.email)).filter(Boolean))]
  const current = [...new Set(list.filter(a => a?.current === true).map(a => mailOf(a?.email)).filter(Boolean))]
  return current.length ? current : mails.length === 1 ? mails : []
}

export function accountPartners(vendors, cell, devices) {
  const group = (Array.isArray(vendors) ? vendors : []).find(v => v.key === cell?.vendor)
  const mine = group?.accounts?.find(a => a.account === cell.account)
  if (!mine) return []
  const noNode = NO_NODE_VENDORS.includes(cell.vendor)
  const out = []
  const seen = new Set()
  for (const d of Array.isArray(devices) ? devices : []) {
    if (!reachable(d) || !Array.isArray(d.buddies)) continue
    if (!noNode) {
      if (!(mine.currentNodes ?? []).includes(d.key)) continue
      if (group.accounts.filter(a => (a.currentNodes ?? []).includes(d.key)).length !== 1) continue
    } else {
      const reported = reportedAccounts(d, cell.vendor)
      const claimed = group.accounts.filter(a => (a.currentNodes ?? []).includes(d.key)).map(a => mailOf(a.account))
      const evidence = reported.length ? reported : claimed.length ? claimed : group.accounts.length === 1 && !(mine.currentNodes ?? []).length ? [mailOf(mine.account)] : []
      if (evidence.length !== 1 || evidence[0] !== mailOf(mine.account)) continue
    }
    for (const f of d.buddies) {
      if (!f?.id || seen.has(f.id) || engineOf(f) !== cell.vendor) continue
      seen.add(f.id)
      out.push({ id: f.id, name: plain(f.nick), device: d.label ?? '' })
    }
  }
  return out
}
