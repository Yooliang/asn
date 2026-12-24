import { t } from '../i18n/t.mjs'
import { plain } from '../chat/text.mjs'
import { NO_NODE_VENDORS } from './account-roster.mjs'
import { RING_LOW_BELOW, RING_WARN_BELOW, arcOf, quotaWallView } from './quota-ring.mjs'

export const QUOTA_WALL_TEXT = Object.freeze({
  get group() { return t('quota_wall.group') },
  get drawerTitle() { return t('quota_wall.drawer_title') },
  get noPartners() { return t('quota_wall.no_partners') },
  get close() { return t('common.close') },
  remain: pct => t('quota_wall.remain', { pct }),
  on: label => t('quota_wall.on', { device: label }),
  legend: Object.freeze([
    Object.freeze({ level: 'ok', get name() { return t('quota_wall.good') }, get range() { return t('quota_wall.range_over', { from: RING_WARN_BELOW }) } }),
    Object.freeze({ level: 'mid', get name() { return t('quota_wall.low') }, get range() { return t('quota_wall.range_between', { from: RING_LOW_BELOW, to: RING_WARN_BELOW }) } }),
    Object.freeze({ level: 'low', get name() { return t('quota_wall.almost_out') }, get range() { return t('quota_wall.range_under', { to: RING_LOW_BELOW }) } }),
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

function deviceAccountOf(group, d) {
  const noNode = NO_NODE_VENDORS.includes(group.key)
  const reported = noNode ? reportedAccounts(d, group.key) : []
  const claimed = group.accounts.filter(a => (a.currentNodes ?? []).includes(d.key)).map(a => mailOf(a.account))
  const [only] = group.accounts
  const lone = noNode && group.accounts.length === 1 && !(only.currentNodes ?? []).length ? [mailOf(only.account)] : []
  const evidence = [reported, claimed, lone].find(list => list.length) ?? []
  return evidence.length === 1 ? evidence[0] : ''
}

const ownLogin = f => engineOf(f) === 'claude' && f?.usage?.customConfig === true

export function accountPartners(vendors, cell, devices) {
  const group = (Array.isArray(vendors) ? vendors : []).find(v => v.key === cell?.vendor)
  const mine = group?.accounts?.find(a => a.account === cell.account)
  if (!mine) return []
  const out = []
  const seen = new Set()
  for (const d of Array.isArray(devices) ? devices : []) {
    if (!reachable(d) || !Array.isArray(d.buddies) || deviceAccountOf(group, d) !== mailOf(mine.account)) continue
    for (const f of d.buddies) {
      if (!f?.id || seen.has(f.id) || engineOf(f) !== cell.vendor || ownLogin(f)) continue
      seen.add(f.id)
      out.push({ id: f.id, name: plain(f.nick), device: d.label ?? '' })
    }
  }
  return out
}
