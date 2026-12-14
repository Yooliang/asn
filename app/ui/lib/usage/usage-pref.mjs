// 手機「對話底部顯示用量列」開關（#2708）：預設開，只影響手機，只存在這支手機的 本機儲存（走 local-prefs.mjs 的唯一出口）。
// 存不進去（私密模式、被擋）：這次照樣生效，但寫 log，下次開啟會回到預設。
import { getLocal, setLocal } from '../settings/local-prefs.mjs'

export const USAGE_BAR_KEY = 'asnUsageBar'

/** 讀開關；沒記過、讀不到、格式不對＝開 */
export const readUsageBar = (storage) => getLocal(USAGE_BAR_KEY, storage) !== 'off'

/** 寫開關。回 true＝已記住；false＝存不進去（已寫 log） */
export function writeUsageBar(on, storage, log = (...a) => console.info('[ASN]', ...a)) {
  const v = on === false ? 'off' : 'on'
  setLocal(USAGE_BAR_KEY, v, storage)
  const saved = getLocal(USAGE_BAR_KEY, storage) === v
  if (!saved) log('[用量] 對話底部用量列的開關存不進這支手機，下次開啟會回到預設')
  return saved
}
