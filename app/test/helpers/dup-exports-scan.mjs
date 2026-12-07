// 找「同一個名字在兩個以上的檔都 export」的畫面程式（#2773）：給同名匯出守門（test/tools/dup-exports-guard.test.mjs）用。
// 為什麼要有：dup-fns-guard 只比「整支函式逐位元相同／換名後相同／結構相同」，同名但內容不同的（fmtTokens 在兩個檔各一份、行為不同）、
// 常數（POLL_MS、NAME_MAX…）都不在它的範圍內；同一個名字在兩處各寫一份，搜名字的人找到哪一份都可能是錯的。
// 範圍：app/ui 底下每支 .mjs／.js。算「宣告在這個檔」的匯出：
//   - `export function／async function／function*／const／let／var／class 名字`
//   - `export { 名字, 本名 as 別名 }`（別名才是對外的名字；後面接 `from` 的是轉手匯出，不算——同一個東西換個檔再丟出去不是另寫一份）
// `export default`、`export *`、`export const { a, b } = …` 這類沒有單一名字的不算。
import fs from 'node:fs'
import path from 'node:path'

const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist'])
const UI_DIRS = ['ui']
const DECL = /^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm
const LIST = /^export\s*\{([^}]*)\}(\s*from\s*['"][^'"]+['"])?/gm

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(full, out)
    } else if (/\.(mjs|js)$/.test(e.name)) out.push(full)
  }
  return out
}

/** 一個檔的文字裡「宣告在這個檔」的匯出名字（不重複） */
export function exportedNames(text) {
  const t = text.replace(/\r\n/g, '\n')
  const names = new Set()
  for (const m of t.matchAll(DECL)) names.add(m[1])
  for (const m of t.matchAll(LIST)) {
    if (m[2]) continue   // `export { x } from './y'`：轉手匯出
    for (const part of m[1].split(',')) {
      const p = part.trim()
      if (p) names.add(p.split(/\s+as\s+/).pop().trim())
    }
  }
  return names
}

/** 名字 → 匯出它的檔（相對 root，用 /，排序）；只留兩個以上的檔都匯出的 */
export function duplicateExports(root) {
  const byName = new Map()
  let scanned = 0
  for (const dir of UI_DIRS) {
    for (const file of walk(path.join(root, dir), [])) {
      scanned += 1
      const rel = path.relative(root, file).split(path.sep).join('/')
      for (const n of exportedNames(fs.readFileSync(file, 'utf8'))) {
        if (!byName.has(n)) byName.set(n, [])
        byName.get(n).push(rel)
      }
    }
  }
  const out = {}
  for (const [name, files] of [...byName].sort(([a], [b]) => a.localeCompare(b))) {
    if (files.length >= 2) out[name] = { copies: files.length, files: files.sort() }
  }
  Object.defineProperty(out, 'scanned', { value: scanned, enumerable: false })
  return out
}

/** 這一次的掃描結果跟基準比：新增的名字、變多的份數、變少的、已經消失的 */
export function diffExports(now, base) {
  const fresh = [], grew = [], shrunk = []
  const show = (n, g) => `${n}（${g.copies} 份）：${g.files.join('、')}`
  for (const [n, g] of Object.entries(now)) {
    if (!(n in base)) fresh.push(show(n, g))
    else if (g.copies > base[n].copies) grew.push(`${show(n, g)}（原本 ${base[n].copies} 份）`)
    else if (g.copies < base[n].copies) shrunk.push(n)
  }
  const gone = Object.keys(base).filter(n => !(n in now))
  return { fresh, grew, shrunk, gone }
}

/** 合成之後同步清單：只留還在、而且沒有變多的，內容換成現況（只會往下改） */
export function syncExports(now, base) {
  const next = {}
  for (const [n, g] of Object.entries(now)) if (n in base && g.copies <= base[n].copies) next[n] = g
  return next
}
