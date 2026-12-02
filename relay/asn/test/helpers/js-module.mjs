// 一支 JS 檔（ui/list.js、ui/m.js、ui/lib/chatpane.mjs…）拆成「本檔＋同名資料夾裡的子模組檔」之後（#2479 清債），
// 掃原始碼找字的測試改讀這個：回「同名資料夾裡所有 .js／.mjs（照路徑排序）＋本檔」接起來的原文，子檔在前、本檔在最後
// （跟 rs-module.mjs 同一個慣例；舊測試常切到第一個出現的位置，子檔在前才不會被提早切到）。
// 例：jsSource('ui/lib/chatpane.mjs') → ui/lib/chatpane/*.mjs 加上 ui/lib/chatpane.mjs。
// 沒有同名資料夾時，就是原樣讀本檔。不支援巢狀以外的規則：資料夾裡的子資料夾也會一起讀。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const clean = text => text.replace(/\r\n/g, '\n')

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full, out)
    else if (/\.m?js$/.test(e.name)) out.push(full)
  }
}

/** 本檔與同名資料夾裡所有子模組檔的原文（子檔在前、本檔在最後）；rel 從 relay/asn（或 root）算起，例如 'ui/list.js' */
export function jsSource(rel, root = ROOT) {
  const file = path.join(root, rel)
  const text = clean(fs.readFileSync(file, 'utf8'))
  const dir = file.replace(/\.m?js$/, '')
  if (dir === file || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return text
  const kids = []
  walk(dir, kids)
  return [...kids.map(k => clean(fs.readFileSync(k, 'utf8'))), text].join('\n')
}

/** 只回子模組檔的檔案清單（從 relay/asn 算起、用 / 分隔），給「每個子檔都要符合某規則」的守門用 */
export function jsParts(rel, root = ROOT) {
  const dir = path.join(root, rel).replace(/\.m?js$/, '')
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return []
  const kids = []
  walk(dir, kids)
  return kids.map(k => path.relative(root, k).replace(/\\/g, '/'))
}
