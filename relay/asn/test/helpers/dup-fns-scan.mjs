// 找「逐位元組相同」的頂層函式（只看正式碼）：給重複函式守門（test/tools/dup-fns-guard.test.mjs）用。
//   Rust：src-tauri/src 底下每支非測試檔的 column-0 `fn`（pub／pub(crate)／pub(super)／async／const／unsafe 都算），
//         從函式那一行到 column-0 的 `}`（單行函式就是那一行）；第一個 `#[cfg(test)] mod x {` 之後不算。
//   JS：  ui、test/smoke、build、ci、plugins、release（原 scripts）底下每支 .mjs／.js 的 column-0 `function`（含 export、async），以及 column-0 的 `const x = (…) => {`（多行箭頭函式），
//         同樣到 column-0 的 `}`。
// 比對時去掉開頭的可見度／export，文件註解與屬性不算；換行統一成 \n。
// 兩種比法：
//   duplicateGroups ：同名＋整支逐位元組相同；
//   renamedGroups   ：換了名字也一樣（把宣告那一行的名字換成 @ 再比），4 行以上、至少兩種名字才算（#2479 清債：只改函式名就逃過守門的盲區）；
//   structuralGroups：結構相同（識別字、字串、數字都抹成同一個記號，只留關鍵字與標點）、8 行以上、至少兩份：抓「複製貼上再改幾個名字／字串」的近似重複。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const SKIP_DIRS = new Set(['node_modules', 'target', 'dist', 'gen', '.git', 'vendor'])
// JS 掃描範圍（相對 relay/asn）：畫面，加上原本放在 scripts/ 的各腳本（4b 搬到 test/smoke 與倉庫根的 build／plugins／release／ci）。
// release／ci 還混著原本在 tools、.github/scripts 的檔（搬前不在掃描範圍），所以這兩個資料夾只列原本在 scripts/ 的檔，掃描範圍和搬前一樣
const JS_DIRS = ['ui', 'test/smoke', '../../build', '../../plugins']
const JS_FILES = [
  ...['bump', 'play-upload', 'play-version', 'prep', 'release-android-lib', 'release-android', 'release-ci', 'release-files', 'release-lib', 'release-play', 'release'].map(n => `../../release/${n}.mjs`),
  ...['fixed-sleeps', 'run-tests', 'test-audit'].map(n => `../../ci/${n}.mjs`),
]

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
// `const x = (a, b) => {`／`const x = async a => {`：只收多行、column-0 的（一行的閉包太瑣碎，不收）
const JS_ARROW = /^(?:export )?const (\w+) = (?:async )?(?:\([^)]*\)|\w+) => \{\s*$/
const RENAMED_MIN_LINES = 4
const STRUCTURAL_MIN_LINES = 8

const isRustTestFile = rel => /(^|\/)tests?\.rs$/.test(rel) || /_tests?\.rs$/.test(rel) || /_it\.rs$/.test(rel) || /(^|\/)tests?\//.test(rel)

/** lines 從 i 起的函式到哪一行結束（含）；找不到回 -1 */
function endOf(lines, i, stop) {
  const l = lines[i]
  if (l.trimEnd().endsWith('}') && l.includes('{') && l.split('{').length === l.split('}').length) return i
  for (let j = i + 1; j < stop; j++) if (lines[j] === '}') return j
  return -1
}

function scanFile(rel, text, heads, stripHead, stopAt) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const stop = stopAt ? stopAt(lines) : lines.length
  const found = []
  let i = 0
  while (i < stop) {
    const m = heads.map(h => h.exec(lines[i])).find(Boolean)
    if (!m) { i += 1; continue }
    const end = endOf(lines, i, stop)
    if (end < 0) { i += 1; continue }
    const body = stripHead(lines.slice(i, end + 1).join('\n'))
    // anon：把宣告那一行的名字換成 @，給「換了名字也一樣」的比對用
    found.push({ rel, line: i + 1, name: m[1], lines: end - i + 1, body, anon: body.replace(m[1], '@') })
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

/** 回所有頂層函式（含只有一份的）：{ lang, rel, line, name, lines, body, anon } */
export function scanFunctions(root) {
  const out = []
  const rsDir = path.join(root, 'src-tauri', 'src')
  for (const f of walk(rsDir, new Set(['.rs']), [])) {
    const rel = path.relative(root, f).split(path.sep).join('/')
    if (isRustTestFile(path.relative(rsDir, f).split(path.sep).join('/'))) continue
    const fns = scanFile(rel, fs.readFileSync(f, 'utf8'), [RS_HEAD], b => b.replace(/^pub(?:\([^)]*\))? /, ''), rustStop)
    for (const x of fns) out.push({ lang: 'rs', ...x })
  }
  const jsFiles = [...JS_DIRS.flatMap(d => walk(path.join(root, d), new Set(['.mjs', '.js']), [])), ...JS_FILES.map(f => path.join(root, f)).filter(f => fs.existsSync(f))]
  for (const f of jsFiles) {
    const rel = path.relative(root, f).split(path.sep).join('/')
    const fns = scanFile(rel, fs.readFileSync(f, 'utf8'), [JS_HEAD, JS_ARROW], b => b.replace(/^export /, ''), null)
    for (const x of fns) out.push({ lang: 'js', ...x })
  }
  return out
}

const sha = t => crypto.createHash('sha1').update(t).digest('hex').slice(0, 10)
const byKey = (a, b) => (a[0] < b[0] ? -1 : 1)

/** 逐位元組相同的函式分組：回 { key → { lang, name, lines, files:[相對路徑:行] } }，只收兩份以上的 */
export function duplicateGroups(root) {
  const by = new Map()
  for (const f of scanFunctions(root)) {
    const key = `${f.lang}:${f.name}:${sha(f.body)}`
    if (!by.has(key)) by.set(key, { lang: f.lang, name: f.name, lines: f.lines, files: [] })
    by.get(key).files.push(`${f.rel}:${f.line}`)
  }
  const out = {}
  for (const [k, v] of [...by.entries()].sort(byKey)) if (v.files.length > 1) out[k] = v
  return out
}

/** 換了名字也一樣的函式分組（宣告的名字換成 @ 再比；RENAMED_MIN_LINES 行以上；至少兩種名字）：{ key → { lang, names, lines, files } } */
export function renamedGroups(root) {
  const by = new Map()
  for (const f of scanFunctions(root)) {
    if (f.lines < RENAMED_MIN_LINES) continue
    const key = `${f.lang}:${sha(f.anon)}`
    if (!by.has(key)) by.set(key, { lang: f.lang, names: new Set(), lines: f.lines, files: [] })
    const g = by.get(key)
    g.names.add(f.name)
    g.files.push(`${f.rel}:${f.line}`)
  }
  const out = {}
  for (const [k, v] of [...by.entries()].sort(byKey)) {
    if (v.files.length > 1 && v.names.size > 1) out[k] = { lang: v.lang, names: [...v.names].sort(), lines: v.lines, files: v.files }
  }
  return out
}

// ---- 結構相同：識別字／字串／數字抹掉再比 ----
const RS_KW = new Set('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while Some None Ok Err Result Option String Vec Box Arc Mutex'.split(' '))
const JS_KW = new Set('async await break case catch class const continue default delete do else export false finally for function if import in instanceof let new null of return switch this throw true try typeof undefined var void while yield'.split(' '))
const RS_TOKENS = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])'|\b\d[\w.]*\b|[A-Za-z_][A-Za-z0-9_]*|\S/g
const JS_TOKENS = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|\b\d[\w.]*\b|[A-Za-z_$][A-Za-z0-9_$]*|\S/g

function skeleton(body, lang) {
  const kw = lang === 'rs' ? RS_KW : JS_KW
  const out = []
  for (const t of body.match(lang === 'rs' ? RS_TOKENS : JS_TOKENS) ?? []) {
    if (t.startsWith('//') || t.startsWith('/*')) continue
    if (t[0] === '"' || t[0] === "'" || t[0] === '`') out.push('S')
    else if (/^\d/.test(t)) out.push('N')
    else if (/^[A-Za-z_$]/.test(t)) out.push(kw.has(t) ? t : 'I')
    else out.push(t)
  }
  return out.join(' ')
}

/** 結構相同的函式分組（`STRUCTURAL_MIN_LINES` 行以上、兩份以上）：{ key → { lang, names, lines, files } } */
export function structuralGroups(root) {
  const by = new Map()
  for (const f of scanFunctions(root)) {
    if (f.lines < STRUCTURAL_MIN_LINES) continue
    const key = `${f.lang}:${sha(skeleton(f.body, f.lang))}`
    if (!by.has(key)) by.set(key, { lang: f.lang, names: new Set(), lines: f.lines, files: [] })
    const g = by.get(key)
    g.names.add(f.name)
    g.files.push(`${f.rel}:${f.line}`)
  }
  const out = {}
  for (const [k, v] of [...by.entries()].sort(byKey)) {
    if (v.files.length > 1) out[k] = { lang: v.lang, names: [...v.names].sort(), lines: v.lines, files: v.files }
  }
  return out
}
