import { rosterView } from '../../app/ui/lib/account/account-roster.mjs'
import { accountPartners } from '../../app/ui/lib/account/quota-wall.mjs'
import { buildDeviceTree } from '../../app/ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../app/ui/lib/device/device-buddies.mjs'
import { usageOf } from '../../app/ui/lib/roster/roster.mjs'

const NO_NODE = ['gemini', 'minimax', 'muse']
const MIN = 60_000
export const isoSecs = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
export const windowsOf = (a, now) => [{ name: 'weekly', left_pct: 50, resets_at: isoSecs(now + 72 * 60 * MIN), read_at: isoSecs(now - MIN), read_node: a.read_node ?? a.seen_node ?? 'Z' }]
export const reportAt = (c, node, now) => isoSecs(now - (c.device?.[node]?.report_min ?? 1) * MIN)

export function rosterJson(c, now) {
  const shown = a => (a.seen_days ?? 0) < 30 && (!a.reporters || a.reporters.some(n => ['W', 'H', 'Z'].includes(n)))
  return {
    now: isoSecs(now),
    accounts: c.accounts.filter(shown).map(a => ({
      vendor: a.vendor, account: a.account, plan: '', windows: windowsOf(a, now), seen_at: isoSecs(now - MIN), seen_node: a.seen_node ?? 'Z', shared: false,
      nodes: (a.on ?? []).map(n => ({ node: n.node, current: n.current, reported_at: reportAt(c, n.node, now), login_failed: false, login_incomplete: false, sub_state: 'unknown' })),
    })),
  }
}

export function pageAccounts(c, devices, now, roster = rosterJson(c, now)) {
  const online = n => c.device?.[n]?.online !== false
  const friends = c.partners.map(p => ({
    id: p.id, nick: p.id, node: p.node, engine: p.engine ?? '', status: online(p.node) ? 'online' : 'offline',
    usage: usageOf({ compact: 0, ...(typeof p.custom === 'boolean' ? { custom_config: p.custom } : {}) }),
  }))
  const reports = Object.fromEntries(devices.map(n => [n, {
    asnOnline: online(n), reportedAt: reportAt(c, n, now),
    accounts: c.accounts.filter(a => !NO_NODE.includes(a.vendor)).flatMap(a => (a.on ?? []).filter(o => o.node === n).map(o => ({ vendor: a.vendor, email: a.account, plan: '', current: o.current }))),
  }]))
  const tree = withDeviceBuddies(buildDeviceTree({ friends, selfNode: 'Z', roster, reports, now }), { friends, selfNode: 'Z' })
  const vendors = rosterView(roster, { now }).vendors
  const out = Object.fromEntries(c.partners.map(p => [p.id, null]))
  for (const v of vendors) for (const a of v.accounts) for (const p of accountPartners(vendors, { vendor: v.key, account: a.account }, tree)) {
    out[p.id] = out[p.id] === null ? a.account : `${out[p.id]}＋${a.account}`
  }
  return out
}
