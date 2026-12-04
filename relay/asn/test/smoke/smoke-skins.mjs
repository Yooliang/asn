// 冒煙情境用的三套外觀清單（#2479 清債：opBox、opProgress、inlinePics、ghost1830、zSetPage 原本各抄一份）。
// 故意寫死、不從 ui/lib/settings/skin.mjs 讀：情境清單若跟著程式一起改，加外觀漏了情境也不會有人發現。
// 不 import 任何本機檔：探測檔不能 import smoke-lib／smoke-fixtures（載入時會卡住），共用的放在這種最底層的小模組。

// 外觀名稱（跟情境名稱、state.skin 用的字一樣）
export const SKIN_NAMES = ['aero', 'modern', 'line']
// [state 裡 skin 的值, 情境名稱用的標籤]：預設外觀 aero 不帶 skin（空字串），其餘兩個帶自己的名字
export const SKIN_PAIRS = [['', 'aero'], ['modern', 'modern'], ['line', 'line']]
