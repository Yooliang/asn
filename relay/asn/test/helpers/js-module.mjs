// 一支 JS 檔（ui/pages/list/list.js、ui/pages/m/m.js、ui/lib/chat/chatpane.mjs…）拆成「本檔＋同名資料夾裡的子模組檔」之後（#2479 清債），
// 掃原始碼找字的測試改讀這個：回「同名資料夾裡所有 .js／.mjs（照路徑排序）＋本檔」接起來的原文，子檔在前、本檔在最後
// （跟 rs-module.mjs 同一個慣例；舊測試常切到第一個出現的位置，子檔在前才不會被提早切到）。
// 例：jsSource('ui/lib/chat/chatpane.mjs') → ui/lib/chat/chatpane/*.mjs 加上 ui/lib/chat/chatpane.mjs。
// 沒有同名資料夾時，就是原樣讀本檔。不支援巢狀以外的規則：資料夾裡的子資料夾也會一起讀。
// 頁面入口例外（畫面批搬位置後）：ui/pages/<頁>/<頁>.js 的子模組檔和入口放在同一個資料夾（原本的 ui/list/、ui/m/ 併進 pages/list/、pages/m/），
// 所以「同名資料夾」就是入口所在的資料夾，子檔＝同資料夾裡除了入口本身以外的 .js／.mjs。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const clean = text => text.replace(/\r\n/g, '\n')

function walk(dir, out, skip = null) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, out, skip)
    else if (/\.m?js$/.test(e.name) && full !== skip) out.push(full)
  }
}

// 子模組檔所在的資料夾；回 { dir, skip }，沒有就回 null
function companion(file) {
  const dir = file.replace(/\.m?js$/, '')
  if (dir !== file && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return { dir, skip: null }
  const parent = path.dirname(file)
  const isPageEntry = path.basename(path.dirname(parent)) === 'pages' && path.basename(parent) === path.basename(dir)
  return isPageEntry ? { dir: parent, skip: file } : null
}

/** 本檔與同名資料夾裡所有子模組檔的原文（子檔在前、本檔在最後）；rel 從 relay/asn（或 root）算起，例如 'ui/pages/list/list.js' */
export function jsSource(rel, root = ROOT) {
  const file = path.join(root, rel)
  const text = clean(fs.readFileSync(file, 'utf8'))
  const c = companion(file)
  if (!c) return text
  const kids = []
  walk(c.dir, kids, c.skip)
  return [...kids.map(k => clean(fs.readFileSync(k, 'utf8'))), text].join('\n')
}

/** 只回子模組檔的檔案清單（從 relay/asn 算起、用 / 分隔），給「每個子檔都要符合某規則」的守門用 */
export function jsParts(rel, root = ROOT) {
  const c = companion(path.join(root, rel))
  if (!c) return []
  const kids = []
  walk(c.dir, kids, c.skip)
  return kids.map(k => path.relative(root, k).replace(/\\/g, '/'))
}
