export const NO_NODE = ['gemini', 'minimax', 'muse']
const MIN = 60_000
export const isoSecs = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
export const windowsOf = (a, now) => [{ name: 'weekly', left_pct: 50, resets_at: isoSecs(now + 72 * 60 * MIN), read_at: isoSecs(now - MIN), read_node: a.read_node ?? a.seen_node ?? 'Z' }]
export const reportAt = (c, node, now) => isoSecs(now - (c.device?.[node]?.report_min ?? 1) * MIN)
export const seenAt = (a, now) => isoSecs(now - (a.seen_days ?? 0) * 1440 * MIN)

export function rosterJson(c, now) {
  const shown = a => (a.seen_days ?? 0) < 30 && (!a.reporters || a.reporters.some(n => ['W', 'H', 'Z'].includes(n)))
  return {
    now: isoSecs(now),
    accounts: c.accounts.filter(shown).sort((x, y) => x.vendor.localeCompare(y.vendor) || x.account.localeCompare(y.account)).map(a => ({
      vendor: a.vendor, account: a.account, plan: '', windows: windowsOf(a, now), seen_at: seenAt(a, now), seen_node: a.seen_node ?? 'Z', shared: false,
      nodes: [...(a.on ?? [])].sort((x, y) => x.node.localeCompare(y.node)).map(n => ({ node: n.node, current: n.current, reported_at: reportAt(c, n.node, now), login_failed: false, login_incomplete: false, sub_state: 'unknown' })),
    })),
  }
}
