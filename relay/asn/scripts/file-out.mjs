// 寫檔的小零件（hit-targets、settings-effects、fixed-sleeps、smoke-ui、ui-shots 共用；#2479 清債：原本各寫一份）。
import fs from 'node:fs'
import path from 'node:path'

// 寫檔；上層資料夾不存在就先建好（含多層）
export const writeFileDeep = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
}

// 基準檔的文字：縮排 1 格的 JSON、CRLF 換行、結尾多一個換行（工作目錄的檔案都是 CRLF）
export const crlfJson = value => JSON.stringify(value, null, 1).replace(/\n/g, '\r\n') + '\r\n'
