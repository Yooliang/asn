// scripts/ 底下各腳本共用的「我在哪裡」：scripts 資料夾、relay/asn（腳本的上一層）、這個檔是不是被直接執行。
// 這支放在 scripts/ 底下，所以算出來的位置跟各腳本自己算的一樣（腳本都在 scripts/ 第一層）；子資料夾（aegis/ 等）的腳本位置不同，不用這支。
// 沒有 import 任何本機檔，誰都能放心 import。
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const scriptsDir = path.dirname(fileURLToPath(import.meta.url))
export const root = path.join(scriptsDir, '..')
export const uiDir = path.join(root, 'ui')   // 畫面（網頁）原始檔：冒煙、截圖、量測各腳本都從這裡開

// 這個檔是不是被直接執行（node scripts/x.mjs），而不是被別人 import；metaUrl 傳呼叫端自己的 import.meta.url
export const isMainScript = metaUrl => !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(metaUrl)
