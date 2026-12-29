import { NO_NODE, reportAt, rosterJson } from '../../../supabase/test/_partner_account_cases.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { usageOf } from '../../ui/lib/roster/roster.mjs'

export function casePage(c, devices, now) {
  const roster = rosterJson(c, now)
  const online = n => c.device?.[n]?.online !== false
  const friends = c.partners.map(p => ({
    id: p.id, nick: p.id, node: p.node, engine: p.engine ?? '', ...(p.model ? { model: p.model } : {}), ...(p.pi_auth ? { piAuth: p.pi_auth } : {}), status: online(p.node) ? 'online' : 'offline',
    usage: usageOf({ compact: 0, ...(typeof p.custom === 'boolean' ? { custom_config: p.custom } : {}) }),
  }))
  const reports = Object.fromEntries(devices.map(n => [n, {
    asnOnline: online(n), reportedAt: reportAt(c, n, now),
    accounts: c.accounts.filter(a => !NO_NODE.includes(a.vendor)).flatMap(a => (a.on ?? []).filter(o => o.node === n).map(o => ({ vendor: a.vendor, email: a.account, plan: '', current: o.current }))),
  }]))
  return { roster, tree: withDeviceBuddies(buildDeviceTree({ friends, selfNode: 'Z', roster, reports, now }), { friends, selfNode: 'Z' }) }
}
