// 建置用的檔案走訪與整個輸出的換名、掃描
import fs from 'node:fs'
import path from 'node:path'
import { findForbidden, GENERIC_FORBIDDEN, renameText } from './names.mjs'

// 這些副檔名不當文字讀；其他一律當文字換名、掃描
const BINARY = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.mp3', '.wav', '.ogg', '.mp4', '.webm', '.pdf', '.wasm'])

export const listFiles = dir => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap(e => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]))

// vendor 是第三方程式（原樣放上去）：不換名、不掃描。rel＝相對輸出根目錄的路徑
export const isVendorPath = rel => rel.split(/[\\/]/).includes('vendor')

const ownFiles = dir => listFiles(dir).filter(f => !isVendorPath(path.relative(dir, f)))
const textFiles = dir => ownFiles(dir).filter(f => !BINARY.has(path.extname(f).toLowerCase()))

export const renameTree = (dir, renames = []) => {
  for (const file of textFiles(dir)) {
    const before = fs.readFileSync(file, 'utf8')
    const after = renameText(before, renames)
    if (after !== before) fs.writeFileSync(file, after)
  }
}

// 回 ['相對路徑:行號 類別「字串」']；檔名本身也掃
export const scanTree = (dir, forbidden = GENERIC_FORBIDDEN) => [
  ...ownFiles(dir).flatMap(f => findForbidden(path.relative(dir, f), forbidden).map(h => `${path.relative(dir, f)} 檔名 ${h.label}「${h.found}」`)),
  ...textFiles(dir).flatMap(f => findForbidden(fs.readFileSync(f, 'utf8'), forbidden).map(h => `${path.relative(dir, f)}:${h.line} ${h.label}「${h.found}」`)),
]
