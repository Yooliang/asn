export const LOCAL_KEYS = ['asnSkin', 'asnCloudNodes', 'asnNewComputerGuideHidden', 'asnUsageBar', 'asnNoticeDismissedBatch', 'asnNoticeNotified', 'asnAvatarStyle', 'asnAccountOpen', 'asnAccountView', 'asnRosterCache', 'asnWebStore', 'asnWebDevice', 'asnBrowserCredential', 'asnWebUsedAt', 'asnBrowserNotify', 'asnListPaneW', 'asnLinkCursor', 'asnResumeCursor', 'asnOpsGoing', 'asnWebSignedOutReason']
const KEEP_KEYS = ['asnSkin', 'asnUsageBar', 'asnAvatarStyle', 'asnListPaneW', 'asnWebDevice', 'asnBrowserCredential', 'asnWebUsedAt']
const check = key => { if (!LOCAL_KEYS.includes(key)) throw new Error(`本機偏好的鍵不在允許清單裡：${key}（要新增請同時改 local-prefs.mjs 與守門測試）`) }
const defaultStorage = () => { try { return globalThis.localStorage ?? null } catch { return null } }
const warn = (what, key, e) => console.warn('[ASN] 本機偏好' + what, key, String(e?.message ?? e))

export const sessionStore = () => { try { return globalThis.sessionStorage ?? null } catch (e) { warn('分頁暫存打不開', 'sessionStorage', e); return null } }

export function getLocal(key, storage = defaultStorage()) {
  check(key)
  try { return storage?.getItem(key) ?? null } catch (e) { warn('讀不到', key, e); return null }
}
export function setLocal(key, v, storage = defaultStorage()) {
  check(key)
  if (!storage) return false
  try { storage.setItem(key, String(v)); return true } catch (e) { warn('存不進去', key, e); return false }
}
export function removeLocal(key, storage = defaultStorage()) {
  check(key)
  if (!storage) return false
  try { storage.removeItem(key); return true } catch (e) { warn('刪不掉', key, e); return false }
}
export const forgetAccountLocals = (storage = defaultStorage()) => LOCAL_KEYS.filter(k => !KEEP_KEYS.includes(k)).forEach(k => removeLocal(k, storage))
