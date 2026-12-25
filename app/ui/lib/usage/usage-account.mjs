import { rosterAccountsOn } from '../account/account-roster.mjs'

const UNKNOWN = { vendor: 'claude', email: '', unknown: true }
const engineOf = f => String(f?.engine || 'claude').toLowerCase()
const customFlagOf = f => f?.usage?.customConfig

export function usageAccountOf(friend, roster, rosterOn = true) {
  if (!rosterOn) return false
  if (!friend) return null
  const engine = engineOf(friend)
  if (engine !== 'claude') {
    const own = friend.node ? rosterAccountsOn(roster, engine, friend.node).filter(a => a.current) : []
    return own.length === 1 && own[0].email ? { vendor: engine, email: own[0].email } : { vendor: engine, email: '', unknown: true }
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
