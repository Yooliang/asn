import { plain } from '../chat/text.mjs'
import { NO_NODE_VENDORS } from './account-roster.mjs'
import { accountVendorOf, isViaPi, needsOwnReport } from '../partner/partner-vendor.mjs'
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

const reachable = d => Boolean(d) && (d.self === true || d.online !== false)

const mailOf = v => String(v ?? '').trim().toLowerCase()

function reportedAccounts(d, vendor) {
  const list = (d.vendors ?? []).find(x => x.key === vendor)?.accounts ?? []
  const mails = [...new Set(list.map(a => mailOf(a?.email)).filter(Boolean))]
  const current = [...new Set(list.filter(a => a?.current === true).map(a => mailOf(a?.email)).filter(Boolean))]
  return current.length ? current : mails.length === 1 ? mails : []
}

function deviceAccountOf(group, d, { guess = true } = {}) {
  const noNode = NO_NODE_VENDORS.includes(group.key)
  const reported = noNode ? reportedAccounts(d, group.key) : []
  const claimed = group.accounts.filter(a => (a.currentNodes ?? []).includes(d.key)).map(a => mailOf(a.account))
  const [only] = group.accounts
  const lone = guess && noNode && group.accounts.length === 1 && !(only.currentNodes ?? []).length ? [mailOf(only.account)] : []
  const evidence = [reported, claimed, lone].find(list => list.length) ?? []
  return evidence.length === 1 ? evidence[0] : ''
}

const ownLogin = f => !isViaPi(f) && accountVendorOf(f) === 'claude' && f?.usage?.customConfig === true

export function accountPartners(vendors, cell, devices) {
  const group = (Array.isArray(vendors) ? vendors : []).find(v => v.key === cell?.vendor)
  const mine = group?.accounts?.find(a => a.account === cell.account)
  if (!mine) return []
  const lone = group.accounts.length === 1
  const out = []
  const seen = new Set()
  for (const d of Array.isArray(devices) ? devices : []) {
    if (!reachable(d) || !Array.isArray(d.buddies) || deviceAccountOf(group, d) !== mailOf(mine.account)) continue
    const told = deviceAccountOf(group, d, { guess: false }) !== ''
    for (const f of d.buddies) {
      if (!f?.id || seen.has(f.id) || accountVendorOf(f) !== cell.vendor || ownLogin(f) || (isViaPi(f) && !lone) || (needsOwnReport(f) && !told)) continue
      seen.add(f.id)
      out.push({ id: f.id, name: plain(f.nick), device: d.label ?? '' })
    }
  }
  return out
}
