import { rosterAccountsOn } from '../account/account-roster.mjs'
import { accountVendorOf, isViaPi } from '../partner/partner-vendor.mjs'

const UNKNOWN = { vendor: 'claude', email: '', unknown: true }
const engineOf = f => String(f?.engine || 'claude').toLowerCase()
const accountsOf = (roster, vendor) => (Array.isArray(roster?.accounts) ? roster.accounts : []).filter(e => String(e?.vendor ?? '').toLowerCase() === vendor && e?.account)
const customFlagOf = f => f?.usage?.customConfig

export function usageAccountOf(friend, roster, rosterOn = true) {
  if (!rosterOn) return false
  if (!friend) return null
  const engine = engineOf(friend)
  if (engine !== 'claude') {
    const vendor = accountVendorOf(friend)
    const own = vendor && friend.node ? rosterAccountsOn(roster, vendor, friend.node).filter(a => a.current) : []
    const sure = own.length === 1 && own[0].email && (!isViaPi(friend) || accountsOf(roster, vendor).length === 1)
    return sure ? { vendor, email: own[0].email } : { vendor: vendor || engine, email: '', unknown: true }
  }
  if (customFlagOf(friend) === true) return { ...UNKNOWN }
  const using = friend.node ? rosterAccountsOn(roster, 'claude', friend.node).filter(a => a.current) : []
  return using.length === 1 && using[0].email ? { vendor: 'claude', email: using[0].email } : { ...UNKNOWN }
}

export function usageAccountFromShare(friend, shared, rosterOn = true) {
  if (!rosterOn) return false
  if (!friend) return null
  if (engineOf(friend) === 'claude' && customFlagOf(friend) === true) return usageAccountOf(friend, null)
  return shared?.[friend.id] ?? usageAccountOf(friend, null)
}
