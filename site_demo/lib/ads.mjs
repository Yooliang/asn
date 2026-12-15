// 預覽建置一律不放廣告資料。
// 畫面上的廣告區塊已由 pages.mjs 拿掉，但 app/ui 裡還有一份廣告清單（標題、副標、網址）：不清掉的話，這些字串會原樣進預覽站。
// 這裡把那個陣列整段換成空陣列；app 把寫法改掉、找不到陣列時建置失敗，不默默讓廣告字串漏出去。
import fs from 'node:fs'
import path from 'node:path'

// 相對 app/ui（輸出裡是 app/）的位置
export const ADS_FILE = 'lib/roster/tabs.mjs'

// 從「export const ADS = [」換行之後，到下一個行首的「]」為止；行首的「]」之後（例如分號）原樣留著
const ADS_ARRAY = /^export const ADS = \[[ \t]*\r?\n[\s\S]*?^\]/m
const ADS_EMPTY = /^export const ADS = \[\s*\]/m

// 回清掉廣告的原始碼；找不到廣告陣列就丟錯
export const clearAds = (source, where = ADS_FILE) => {
  if (ADS_EMPTY.test(source)) return source
  if (!ADS_ARRAY.test(source)) {
    throw new Error(`預覽建置找不到廣告資料（${where} 裡的 export const ADS = [ … ]，陣列要從這一行開始、到某一行行首的 ] 結束）：app 的寫法改了，請更新 site_demo/lib/ads.mjs，否則廣告字串會原樣進預覽站`)
  }
  return source.replace(ADS_ARRAY, 'export const ADS = []')
}

// appDir＝輸出裡 app 資料夾（app/ui 複製過去的地方）
export const clearAdsIn = appDir => {
  const file = path.join(appDir, ADS_FILE)
  if (!fs.existsSync(file)) throw new Error(`預覽建置找不到廣告資料所在的檔（app/ui/${ADS_FILE}）：app 的檔案搬了，請更新 site_demo/lib/ads.mjs`)
  const before = fs.readFileSync(file, 'utf8')
  const after = clearAds(before)
  if (after !== before) fs.writeFileSync(file, after)
}
