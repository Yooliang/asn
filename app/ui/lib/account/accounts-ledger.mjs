import { quotaTimeline, rosterOk, rosterView } from './account-roster.mjs'
import { accountPartners, wallCellKey } from './quota-wall.mjs'
import { clearRosterCache } from './roster-cache.mjs'

const reason = e => (typeof e === 'string' ? e : String(e?.message ?? e))

export function ledgerQuota(roster, { nodeLabel } = {}) {
  const entries = new Map((roster?.accounts ?? []).map(e => [wallCellKey(String(e?.vendor ?? '').toLowerCase(), String(e?.account ?? '').trim()), e]))
  return Object.fromEntries((rosterView(roster)?.vendors ?? []).flatMap(v => v.accounts.map(a => {
    const key = wallCellKey(v.key, a.account)
    return [key, { vendor: v.key, vendor_label: v.label, account: a.account, plan: a.plan, lapsed: a.subLapsed, ...quotaTimeline(entries.get(key), { nodeLabel }) }]
  })))
}

export function ledgerPartners(roster, devices) {
  const vendors = rosterView(roster)?.vendors ?? []
  return Object.fromEntries(vendors.flatMap(v => v.accounts.map(a => [wallCellKey(v.key, a.account), accountPartners(vendors, { vendor: v.key, account: a.account }, devices)])))
}

export function createAccountsLedger({ api, log = (...a) => console.info(...a), clearOld = clearRosterCache }) {
  const load = async () => {
    try {
      const v = await api.ledgerRead()
      clearOld()
      if (rosterOk(v?.data)) return v.data
      if (v?.error !== 'no_snapshot') log('[ledger] accounts book unreadable, waiting for the backend roster', v?.error ?? '')
    } catch (e) { log('[ledger] accounts book read failed, waiting for the backend roster', reason(e)) }
    return null
  }
  const save = async (roster, { devices = [], nodeLabel } = {}) => {
    try {
      const v = await api.ledgerSave(roster.now, ledgerQuota(roster, { nodeLabel }), ledgerPartners(roster, devices))
      if (v?.ok === true) return true
      log('[ledger] accounts book not saved', v?.error ?? '')
    } catch (e) { log('[ledger] accounts book save failed', reason(e)) }
    return false
  }
  return { load, save }
}

export function keepAccountsLedger({ watch, computed, state, ledger, devices, nodeLabel }) {
  const partners = computed(() => (state.rosterLive ? JSON.stringify(ledgerPartners(state.roster, devices())) : ''))
  watch([() => state.rosterReads, partners], () => { void ledger.save(state.roster, { devices: devices(), nodeLabel: nodeLabel() }) })
}
