export const LOCAL_KEYS = ['asnSkin', 'asnCloudNodes', 'asnNewComputerGuideHidden', 'asnUsageBar', 'asnNoticeDismissedBatch', 'asnNoticeNotified', 'asnAvatarStyle']

const check = key => { if (!LOCAL_KEYS.includes(key)) throw new Error(`本機偏好的鍵不在允許清單裡：${key}（要新增請同時改 local-prefs.mjs 與守門測試）`) }
const defaultStorage = () => { try { return globalThis.localStorage ?? null } catch { return null } }

export function getLocal(key, storage = defaultStorage()) {
  check(key)
  try { return storage?.getItem(key) ?? null } catch { return null }
}
export function setLocal(key, v, storage = defaultStorage()) {
  check(key)
  try { storage?.setItem(key, String(v)) } catch { /* 存不進去就當沒存 */ }
}
export function removeLocal(key, storage = defaultStorage()) {
  check(key)
  try { storage?.removeItem(key) } catch { /* 刪不掉就算了 */ }
}
