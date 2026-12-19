import { getLocal, setLocal, removeLocal } from '../settings/local-prefs.mjs'
import { rosterOk } from './account-roster.mjs'

export const ROSTER_CACHE_KEY = 'asnRosterCache'

const warn = (what, e) => console.warn('[ASN] 帳號列表快取' + what, String(e?.message ?? e))

export function loadRosterCache(storage) {
  const raw = getLocal(ROSTER_CACHE_KEY, storage)
  if (raw === null) return null
  try {
    const v = JSON.parse(raw)
    return rosterOk(v) ? v : null
  } catch (e) { warn('格式不對，當沒有', e); return null }
}

export function saveRosterCache(roster, storage) {
  if (!rosterOk(roster)) return false
  try { return setLocal(ROSTER_CACHE_KEY, JSON.stringify(roster), storage) } catch (e) { warn('存不進去', e); return false }
}

export const clearRosterCache = storage => removeLocal(ROSTER_CACHE_KEY, storage)
