import { getLocal, setLocal } from '../settings/local-prefs.mjs'

const OPEN_KEY = 'asnAccountOpen'

export function readOpenVendors() {
  const raw = getLocal(OPEN_KEY)
  if (!raw) return []
  try {
    const keys = JSON.parse(raw)
    return Array.isArray(keys) ? keys.filter(k => typeof k === 'string') : []
  } catch (e) {
    console.warn('[ASN] 帳號頁展開記錄讀不懂', String(e?.message ?? e))
    return []
  }
}

export const saveOpenVendors = keys => setLocal(OPEN_KEY, JSON.stringify([...keys]))
