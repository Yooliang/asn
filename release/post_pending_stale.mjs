// 待貼項目「已過時」的判斷（#2790）：--post-pending 在認領與貼出之前，先找出不用再貼的項目。
// 只有兩種，而且都要「明確確認」，不確定一律不算過時（照舊留在佇列、照舊 stop）：
//   1. 標籤已指向別的提交：GitHub 上標籤存在、而且指向的 commit 開頭不等於這一筆的 commit。查不到、gh 出錯、逾時都不算。
//   2. 已被更新的版本取代（只丟失敗類回報）：state.json 的 done 裡，同平台有 result 為 published 的紀錄，版號（逐段比數字）
//      不比這一筆小（那一版之後或同版已發佈成功，失敗回報就沒意義了）。已發佈通知不因為有新版就丟（#3016）。
//      state 讀不到、壞掉、結構不認得時，當作沒有這個資訊。
// 這裡只判斷，不改佇列；移除由呼叫端在待貼鎖內一次做完。
import { validateState, compareVersions } from './auto_publish_core.mjs'
import { isSemver, isPlatform } from './post_pending.mjs'
import { checkTag, tagOfItem, TAG_MISMATCH } from './post_pending_rules.mjs'

export const STALE_SUPERSEDED = 'superseded'
export const STALE_TAG_MOVED = 'tag-moved'

// 各平台最新的「已發佈」版號，例如 { desktop: '0.3.4', linux: '0.3.3' }；沒有就沒有那個鍵。
// 讀不到、壞掉、結構不認得一律回空物件（不丟例外、不新增告警）
export function latestPublished(opts, deps) {
  const latest = {}
  try {
    if (!deps.exists(opts.state)) return latest
    const st = JSON.parse(deps.readFile(opts.state))
    if (!validateState(st).ok) throw new Error('state 結構不認得')
    for (const [key, rec] of Object.entries(st.done)) {
      const parts = key.split('@')
      if (parts.length !== 2 || !isPlatform(parts[0]) || !isSemver(parts[1]) || rec?.result !== 'published') continue
      const [platform, version] = parts
      if (latest[platform] === undefined || compareVersions(version, latest[platform]) > 0) latest[platform] = version
    }
    return latest
  } catch {
    deps.log('讀不到可用的 state 檔，這一輪不用「已被更新的版本取代」判斷過時')
    return {}
  }
}

// 同版或更新的版本已發佈：失敗類回報沒意義了。已發佈通知一律不算（#3016）
export function supersededBy(item, latest) {
  const v = latest[item.platform]
  if (v === undefined || item.kind === 'published') return false
  return compareVersions(v, item.version) >= 0
}

// 回 [{ item, why }]：items 裡確認已過時的項目，why 是 STALE_SUPERSEDED 或 STALE_TAG_MOVED。
// skip(item)：不看的項目（例如別人正在處理的）。先用 state 判斷（不用網路），再對剩下的問 GitHub；
// 同一個標籤、同一個 commit 只問一次
export function findStale(items, opts, deps, skip = () => false) {
  const latest = latestPublished(opts, deps)
  const asked = new Map()
  const found = []
  for (const item of items) {
    if (skip(item)) continue
    if (supersededBy(item, latest)) { found.push({ item, why: STALE_SUPERSEDED }); continue }
    if (!isPlatform(item.platform)) continue
    const key = `${tagOfItem(item)} ${item.commit}`
    if (!asked.has(key)) asked.set(key, checkTag(item, deps).reason === TAG_MISMATCH)
    if (asked.get(key)) found.push({ item, why: STALE_TAG_MOVED })
  }
  return found
}
