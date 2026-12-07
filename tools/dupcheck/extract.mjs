// 從原始檔取出一個函式的原始碼（JS／MJS／TS／Rust）。用括號深度粗略判斷結尾，不是完整的剖析器：
// 取不準時報告裡會附上實際取到的原始碼，由人看；上限 MAX_LINES 行，超過就截斷並標記。
import fs from 'node:fs'
import path from 'node:path'

export const MAX_LINES = 80
const CONTINUES = /(=>|=|\(|,|&&|\|\||\?|:|\+|-|\*|\/)\s*$/

/** 找出宣告這個名字的行號（0 起算）；沒有回 -1 */
export function findStart(lines, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^\\s*(export\\s+)?(pub(\\([a-z]+\\))?\\s+)?(async\\s+)?(function\\*?\\s+${esc}\\b|(const|let|var)\\s+${esc}\\b|fn\\s+${esc}\\b)`)
  return lines.findIndex(l => re.test(l))
}

const depthDelta = line => {
  const code = line.replace(/\/\/.*$/, '').replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""')
  let d = 0
  for (const ch of code) d += '([{'.includes(ch) ? 1 : ')]}'.includes(ch) ? -1 : 0
  return d
}

/** 從 start 行往下取到括號深度回到 0 且這一行不是接著下一行為止 */
export function sliceFrom(lines, start) {
  const out = []
  let depth = 0
  for (let i = start; i < lines.length; i++) {
    out.push(lines[i])
    depth += depthDelta(lines[i])
    if (depth <= 0 && !CONTINUES.test(lines[i])) break
    if (out.length >= MAX_LINES) return { text: out.join('\n'), truncated: true }
  }
  return { text: out.join('\n'), truncated: false }
}

const TOP_CONST = /^(?:export\s+)?const\s+([A-Za-z_]\w*)\s*=\s*(?!(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>)/
const MAX_DEPS = 5
const MAX_DEP_LINES = 6

/**
 * 函式用到、而且宣告在同一檔最上層的常數（不含箭頭函式）。Jev 看不到檔案其餘部分，
 * 門檻、單位表這類常數不給它，「同一條規則」就只看得到一半（12-06 對照組 fmtCount 0.67 的原因之一）。
 * 回 { text, names }；text 附在函式後面，標明是同檔常數，不當成函式本體。
 */
export function sameFileConsts(lines, fnText, fnStart) {
  const names = []
  const chunks = []
  lines.forEach((l, i) => {
    if (names.length >= MAX_DEPS || i === fnStart) return
    const m = TOP_CONST.exec(l)
    if (!m || names.includes(m[1])) return
    if (!new RegExp(`\\b${m[1]}\\b`).test(fnText)) return
    const { text } = sliceFrom(lines.slice(i, i + MAX_DEP_LINES), 0)
    if (fnText.includes(text)) return
    names.push(m[1])
    chunks.push(text)
  })
  return { text: chunks.length ? `\n// ── 同檔最上層常數（供對照，不是函式本體）──\n${chunks.join('\n')}` : '', names }
}

const ALLOWED_EXT = new Set(['.mjs', '.js', '.ts', '.rs'])

/**
 * 只准讀 repo 裡的原始碼檔：解析後必須在 repo 之內（擋 ../、絕對路徑、符號連結繞出去），副檔名只准 .mjs／.js／.ts／.rs，
 * 檔名或任何一層資料夾不准以點開頭（.env 這類檔會把金鑰當成原始碼送去後台）。不合就丟錯，不去讀。
 */
export function safePath(repo, file) {
  const root = fs.realpathSync(path.resolve(repo))
  const full = path.resolve(root, String(file ?? ''))
  const rel = path.relative(root, full)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`不在 repo 內，不讀：${file}`)
  const real = fs.existsSync(full) ? fs.realpathSync(full) : full
  const realRel = path.relative(root, real)
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) throw new Error(`不在 repo 內，不讀：${file}`)
  // 點開頭與副檔名：連結本身與它指向的真實檔都要過（repo 內的符號連結 x.mjs → .env 也擋）
  for (const r of [rel, realRel]) {
    if (r.split(path.sep).some(seg => seg.startsWith('.'))) throw new Error(`不讀點開頭的檔或資料夾：${file}`)
    if (!ALLOWED_EXT.has(path.extname(r).toLowerCase())) throw new Error(`只讀 .mjs／.js／.ts／.rs 原始碼：${file}`)
  }
  return full
}

/**
 * spec：{ file, name, line? }，file 相對 repo 根；有 line（1 起算）就直接從那行取，沒有就依名字找。
 * 回 { name, file, source, line, truncated, deps }；找不到丟錯。JS／TS 會附同檔常數（deps 是常數名稱）。
 */
export function extractFn(repo, spec) {
  const full = safePath(repo, spec.file)
  const lines = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n').split('\n')
  const start = spec.line ? spec.line - 1 : findStart(lines, spec.name)
  if (start < 0 || start >= lines.length) throw new Error(`找不到 ${spec.name}：${spec.file}`)
  const { text, truncated } = sliceFrom(lines, start)
  const isJs = /\.(mjs|js|ts)$/.test(spec.file)
  const { text: extra, names } = isJs ? sameFileConsts(lines, text, start) : { text: '', names: [] }
  return { name: spec.name, file: spec.file, source: text + extra, line: start + 1, truncated, deps: names }
}
