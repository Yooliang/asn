// 找「逐位元組相同」的頂層函式（只看正式碼）：給重複函式守門（test/dup-fns-guard.test.mjs）用。
//   Rust：src-tauri/src 底下每支非測試檔的 column-0 `fn`（pub／pub(crate)／pub(super)／async／const／unsafe 都算），
//         從函式那一行到 column-0 的 `}`（單行函式就是那一行）；第一個 `#[cfg(test)] mod x {` 之後不算。
//   JS：  ui、scripts 底下每支 .mjs／.js 的 column-0 `function`（含 export、async），同樣到 column-0 的 `}`。
// 比對時去掉開頭的可見度／export，文件註解與屬性不算；換行統一成 \n。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const SKIP_DIRS = new Set(['node_modules', 'target', 'dist', 'gen', '.git'])

function walk(dir, exts, out) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(full, exts, out)
    } else if (exts.has(path.extname(e.name))) out.push(full)
  }
  return out
}

const RS_HEAD = /^(?:pub(?:\([^)]*\) )? ?)?(?:const )?(?:async )?(?:unsafe )?fn (\w+)/
const JS_HEAD = /^(?:export )?(?:async )?function\*? (\w+)\s*\(/

const isRustTestFile = rel => /(^|\/)tests?\.rs$/.test(rel) || /_tests?\.rs$/.test(rel) || /_it\.rs$/.test(rel) || /(^|\/)tests?\//.test(rel)

/** lines 從 i 起的函式到哪一行結束（含）；找不到回 -1 */
function endOf(lines, i, stop) {
  const l = lines[i]
  if (l.trimEnd().endsWith('}') && l.includes('{') && l.split('{').length === l.split('}').length) return i
  for (let j = i + 1; j < stop; j++) if (lines[j] === '}') return j
  return -1
}

function scanFile(rel, text, head, stripHead, stopAt) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const stop = stopAt ? stopAt(lines) : lines.length
  const found = []
  let i = 0
  while (i < stop) {
    const m = head.exec(lines[i])
    if (!m) { i += 1; continue }
    const end = endOf(lines, i, stop)
    if (end < 0) { i += 1; continue }
    const body = stripHead(lines.slice(i, end + 1).join('\n'))
    found.push({ rel, line: i + 1, name: m[1], lines: end - i + 1, body })
    i = end + 1
  }
  return found
}

const rustStop = lines => {
  for (let i = 0; i + 1 < lines.length; i++) {
    if (lines[i].startsWith('#[cfg(test)]') && /^(pub )?mod \w+ \{/.test(lines[i + 1])) return i
  }
  return lines.length
}

/** 回所有頂層函式（含只有一份的）：{ lang, rel, line, name, lines, body } */
export function scanFunctions(root) {
  const out = []
  const rsDir = path.join(root, 'src-tauri', 'src')
  for (const f of walk(rsDir, new Set(['.rs']), [])) {
    const rel = path.relative(root, f).split(path.sep).join('/')
    if (isRustTestFile(path.relative(rsDir, f).split(path.sep).join('/'))) continue
    const fns = scanFile(rel, fs.readFileSync(f, 'utf8'), RS_HEAD, b => b.replace(/^pub(?:\([^)]*\))? /, ''), rustStop)
    for (const x of fns) out.push({ lang: 'rs', ...x })
  }
  for (const d of ['ui', 'scripts']) {
    for (const f of walk(path.join(root, d), new Set(['.mjs', '.js']), [])) {
      const rel = path.relative(root, f).split(path.sep).join('/')
      const fns = scanFile(rel, fs.readFileSync(f, 'utf8'), JS_HEAD, b => b.replace(/^export /, ''), null)
      for (const x of fns) out.push({ lang: 'js', ...x })
    }
  }
  return out
}

/** 逐位元組相同的函式分組：回 { key → { lang, name, lines, files:[相對路徑:行] } }，只收兩份以上的 */
export function duplicateGroups(root) {
  const by = new Map()
  for (const f of scanFunctions(root)) {
    const key = `${f.lang}:${f.name}:${crypto.createHash('sha1').update(f.body).digest('hex').slice(0, 10)}`
    if (!by.has(key)) by.set(key, { lang: f.lang, name: f.name, lines: f.lines, files: [] })
    by.get(key).files.push(`${f.rel}:${f.line}`)
  }
  const out = {}
  for (const [k, v] of [...by.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) if (v.files.length > 1) out[k] = v
  return out
}
