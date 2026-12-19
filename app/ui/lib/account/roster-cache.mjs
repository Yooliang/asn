import { getLocal, setLocal, removeLocal } from '../settings/local-prefs.mjs'
import { rosterOk } from './account-roster.mjs'

export const ROSTER_CACHE_KEY = 'asnRosterCache'

export function loadRosterCache(storage) {
  try {
    const v = JSON.parse(getLocal(ROSTER_CACHE_KEY, storage) ?? 'null')
    return rosterOk(v) ? v : null
  } catch { return null }
}

export function saveRosterCache(roster, storage) {
  if (!rosterOk(roster)) return false
  try { return setLocal(ROSTER_CACHE_KEY, JSON.stringify(roster), storage) } catch { return false }
}

export const clearRosterCache = storage => removeLocal(ROSTER_CACHE_KEY, storage)
