// 現成匯出索引（#2773 第 3 項）：開工前用關鍵字找「已經有的」共用匯出，不要再另寫一份。
// 當場掃程式、不存任何索引檔，所以不會過期。掃描規則（哪些算「宣告在這個檔」的匯出）直接用同名匯出守門的掃描器（dup-exports-scan.mjs）。
// 每筆：名字、種類、檔案（用 / 分隔，Windows 與 Linux 一樣）、行號、註解第一句。註解只認緊貼在宣告正上方的 `/** */` 或連續的 `//` 行
// （中間隔了空行的是別段的說明，不算）；沒有註解的照樣列出、找得到，只是註解欄寫「（沒有註解）」。
import fs from 'node:fs'
import path from 'node:path'
import { exportedDecls, walk } from './dup-exports-scan.mjs'

export const NO_COMMENT = '（沒有註解）'
export const NOT_FOUND = '沒有現成的'
export const DEFAULT_LIMIT = 40
const SENTENCE_MAX = 80   // 註解第一句太長就切在這裡加「…」，避免一行印不完

// 句子結尾：全形句號、驚嘆號、問號，或半形句號加空白／行尾
const SENTENCE_END = /[。！？]|\.(?:\s|$)/

/** 這一行是不是 `//` 註解：回去掉 `//` 之後的字，不是就回 null */
const lineComment = line => (/^\s*\/\/(.*)$/.exec(line) ?? [])[1]?.trim() ?? null

/** 分隔線式的標題（`---------- 邀請 ----------`、`── 用量 ──`、`=====`）：是一段程式的標題，不是這個匯出的說明 */
const isDivider = l => /^[-─━═=_*#~+]{3,}/.test(l) && /[-─━═=_*#~+]{3,}$/.test(l)

/** 緊貼在 lines[end]（宣告那一行）上方的註解文字（一行一個元素、已去掉記號）；沒有就回 [] */
function commentLinesAbove(lines, end) {
  let i = end - 1
  if (i < 0) return []
  const last = lines[i].trim()
  if (last.endsWith('*/')) {   // 區塊註解：往上找到 `/*` 那一行；那一行要是以 `/*` 開頭（不是程式後面順手加的 `/* x */`）
    let j = i
    while (j >= 0 && !lines[j].includes('/*')) j--
    if (j < 0 || !lines[j].trim().startsWith('/*')) return []
    const body = lines.slice(j, i + 1).map(l => l.replace(/^\s*\/\*+/, '').replace(/\*+\/\s*$/, '').replace(/^\s*\*+ ?/, '').trim())
    const cut = body.findIndex(l => l.startsWith('@'))   // `@param` 之後不是說明
    return (cut < 0 ? body : body.slice(0, cut)).filter(l => l && !isDivider(l))
  }
  const out = []
  while (i >= 0 && lineComment(lines[i]) !== null) { out.unshift(lineComment(lines[i])); i-- }
  return out.filter(l => l && !isDivider(l))
}

/** 註解文字的第一句：把各行接起來，切在第一個句子結尾（不含句號）；沒有結尾就整段，太長加「…」 */
export function firstSentence(commentLines) {
  const joined = commentLines.reduce((acc, l) => (acc && /[\x20-\x7e]$/.test(acc) && /^[\x20-\x7e]/.test(l) ? `${acc} ${l}` : acc + l), '')
  const m = SENTENCE_END.exec(joined)
  const one = (m ? joined.slice(0, m.index) : joined).trim()
  const chars = [...one]
  return chars.length > SENTENCE_MAX ? `${chars.slice(0, SENTENCE_MAX).join('')}…` : one
}

/** text 裡宣告 local 這個名字（沒有 export 的 function／const／let／var／class）的那一行開頭位置；找不到回 -1 */
function localDeclIndex(t, local) {
  const re = new RegExp(`^(?:async\\s+)?(?:function\\*?|const|let|var|class)\\s+${local.replace(/[$]/g, '\\$&')}(?![\\w$])`, 'm')
  return re.exec(t)?.index ?? -1
}

/** 一個檔的索引：[{ name, kind, file, line, comment }]（同一個名字在同一個檔只留第一筆）；file 由呼叫端給（已經是 / 分隔） */
export function indexFile(text, file) {
  const t = text.replace(/\r\n/g, '\n')
  const lines = t.split('\n')
  const lineOf = index => t.slice(0, index).split('\n').length   // 1 起算
  const seen = new Set()
  const out = []
  for (const d of exportedDecls(t)) {
    if (seen.has(d.name)) continue
    seen.add(d.name)
    let at = d.index
    if (d.kind === 'list') {   // `export { a as b }`：註解要看 a 本身宣告的地方，找不到才看清單那一行
      const li = localDeclIndex(t, d.local)
      if (li >= 0 && commentLinesAbove(lines, lineOf(li) - 1).length) at = li
    }
    const comment = firstSentence(commentLinesAbove(lines, lineOf(at) - 1))
    out.push({ name: d.name, kind: d.kind, file, line: lineOf(d.index), comment })
  }
  return out
}

/**
 * root 底下 dirs（相對 root）每支檔的索引，依檔案路徑、行號排序（碼位，不依語系）。
 * prefix 加在檔案路徑前面（例如 'app/'），讓印出來的路徑是從 repo 根目錄起算、可以直接貼去 grep。
 */
export function buildIndex(root, { dirs = ['ui/lib'], prefix = '' } = {}) {
  const entries = []
  for (const dir of dirs) {
    for (const abs of walk(path.join(root, dir), [])) {
      const rel = prefix + path.relative(root, abs).split(path.sep).join('/')
      entries.push(...indexFile(fs.readFileSync(abs, 'utf8'), rel))
    }
  }
  return entries.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line))
}

/**
 * 用關鍵字找：關鍵字對「名字＋檔案路徑＋註解」不分大小寫做子字串比對；預設每個關鍵字都要命中（any＝任一個命中就算）。
 * 沒帶關鍵字就是全部。回 { hits, total, shown }：hits＝命中的全部、shown＝印出來的（最多 limit 筆，limit 0＝不限）。
 */
export function searchIndex(entries, keywords = [], { any = false, limit = DEFAULT_LIMIT } = {}) {
  const ks = keywords.map(k => k.toLowerCase()).filter(Boolean)
  const hits = ks.length === 0 ? entries : entries.filter(e => {
    const hay = `${e.name} ${e.file} ${e.comment}`.toLowerCase()
    return any ? ks.some(k => hay.includes(k)) : ks.every(k => hay.includes(k))
  })
  const cap = ks.length === 0 || limit <= 0 ? hits.length : limit
  return { hits, total: entries.length, shown: hits.slice(0, cap) }
}

/** 一筆印成一行 */
export const formatEntry = e => `${e.name}  [${e.kind}]  ${e.file}:${e.line}  ${e.comment || NO_COMMENT}`

/** 搜尋結果印成給人看的文字（多行）；沒命中要明白講「沒有現成的」，不留空白 */
export function formatResult(result, keywords, scope) {
  const { hits, total, shown } = result
  if (hits.length === 0) {
    return [`${NOT_FOUND}：${keywords.join('、')}（在 ${scope} 掃了 ${total} 個匯出）。`,
      '可以新寫；寫完在 PR 說明的「先搜再寫：」那一行列出這些關鍵字。換個說法（英文名、畫面上那句話、別的叫法）再搜一次比較保險。'].join('\n')
  }
  const lines = shown.map(formatEntry)
  if (shown.length < hits.length) lines.push(`還有 ${hits.length - shown.length} 筆沒印，請加關鍵字縮小範圍（或加 --limit 0 全部印出）。`)
  return lines.join('\n')
}
