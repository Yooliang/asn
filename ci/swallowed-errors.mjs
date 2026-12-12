import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { isRustTestFile, maskRust, rustProd } from '../app/test/helpers/hint-registry-scan.mjs'
import { stripSlashComments } from '../app/test/helpers/name-key-strip.mjs'
import { existsAt, showAt } from '../app/test/helpers/pr-base.mjs'
import { compareComments, isScannedFile, kindOfFile, scannedFiles } from './comment-lines.mjs'

export const SWALLOW_BASELINE = path.join(repoRoot, 'app', 'test', 'golden', 'swallowed-errors.json')
export const SWALLOW_BASELINE_GIT = 'app/test/golden/swallowed-errors.json'
export const SWALLOW_UPDATE_CMD = 'node ci/swallowed-errors.mjs --update'
export const SWALLOW_HOW = '怎麼辦：在吞掉的地方記一行 log；確實不用記的，在基準檔的 exempt 欄寫這個檔的處數（count）與原因（why）。'
export const MIN_WHY = 6

const FRONT = /^app\/ui\/.*\.(?:js|mjs|html)$/
const RUST = /^app\/src-tauri\/src\/.*\.rs$/
const RUST_TEST_PATH = /\/tests\/|\/testsupport\.rs$/

const CATCH_BLOCK = /(?<![\w$.])catch\s*(?:\([^()]*\)\s*)?\{/g
const PROMISE_CALL = /\.(catch|then)\s*\(/g
const EMPTY_VALUE = String.raw`(?:null|undefined|false|0|void\s+0|''|""|\x60\x60|\[\s*\]|\{\s*\}|\(\s*\{\s*\}\s*\))`
const KEYWORDS = 'return|throw|await|new|typeof|delete|yield|break|continue|if|else|for|while|do|switch|case|default|try|catch|finally|var|let|const|function|class|async|import|export|in|of|instanceof|void'
const TRIVIAL_STATEMENT = new RegExp(String.raw`(?<![\w$.])(?:return(?:[ \t]+${EMPTY_VALUE})?(?=[ \t]*(?:;|\n|$))|void\s+[\w$]+|${EMPTY_VALUE}(?![\w$.])|(?!(?:${KEYWORDS})(?![\w$]))[A-Za-z_$][\w$]*(?![\w$]))`, 'g')
const QUIET_ARROW = new RegExp(String.raw`^(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>\s*(?:${EMPTY_VALUE}|\{([\s\S]*)\})$`)
const QUIET_FUNCTION = /^(?:async\s+)?function\s*[\w$]*\s*\([^()]*\)\s*\{([\s\S]*)\}$/
const LET_DROP = /\blet\s+_\s*(?::[^=;]*)?=(?!=)/g
const BARE_DROP = /(?:^|(?<=[;{}]))[ \t]*_\s*=(?![=>])/gm
const CALL = /(?<!\w)(?!(?:Some|Ok|Err)\b)[A-Za-z_]\w*\s*\(|[)\]>?]\s*\(|\w!\s*[([{]/
const SCRIPT_BLOCK = /(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)/gi

const blank = s => s.replace(/[^\n]/g, ' ')
const isTrivialBody = body => body.replace(TRIVIAL_STATEMENT, '').replace(/[\s;]+/g, '') === ''

const closingAt = (shape, open) => {
  let depth = 0
  for (let k = open; k < shape.length; k++) {
    const c = shape[k]
    if (c === '(' || c === '[' || c === '{') depth++
    else if ((c === ')' || c === ']' || c === '}') && --depth === 0) return k
  }
  return -1
}

const argsAt = (shape, open) => {
  const close = closingAt(shape, open)
  if (close < 0) return []
  const args = []
  let depth = 0
  let from = open + 1
  for (let k = open; k <= close; k++) {
    const c = shape[k]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (c === ',' && depth === 1) { args.push(shape.slice(from, k)); from = k + 1 }
  }
  return [...args, shape.slice(from, close)].map(a => a.trim()).filter(Boolean)
}

const isQuietHandler = arg => {
  const body = QUIET_ARROW.exec(arg) ?? QUIET_FUNCTION.exec(arg)
  return body !== null && (body[1] === undefined || isTrivialBody(body[1]))
}

const quietCatches = shape => [...shape.matchAll(CATCH_BLOCK)]
  .filter(m => {
    const open = m.index + m[0].length - 1
    const close = closingAt(shape, open)
    return close > open && isTrivialBody(shape.slice(open + 1, close))
  })
  .map(m => m.index)

const quietPromises = shape => [...shape.matchAll(PROMISE_CALL)]
  .filter(m => {
    const args = argsAt(shape, m.index + m[0].length - 1)
    const handler = m[1] === 'catch' ? (args.length === 1 ? args[0] : null) : (args.length === 2 ? args[1] : null)
    return handler !== null && isQuietHandler(handler)
  })
  .map(m => m.index)

export const isScannedForSwallow = file => FRONT.test(file) ||
  (RUST.test(file) && !isRustTestFile(path.posix.basename(file)) && !RUST_TEST_PATH.test(file))

const statementFrom = (shape, from) => {
  let depth = 0
  for (let k = from; k < shape.length; k++) {
    const c = shape[k]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    if (depth === 0 && c === '=' && shape[k + 1] === '>') return null
    if (depth < 0 || (depth === 0 && c === ';')) return shape.slice(from, k)
  }
  return shape.slice(from)
}

const rustHits = text => {
  const shape = maskRust(rustProd(text), true)
  const drops = [LET_DROP, BARE_DROP].flatMap(re => [...shape.matchAll(re)])
  const hits = drops.filter(m => {
    const statement = statementFrom(shape, m.index + m[0].length)
    return statement !== null && CALL.test(statement)
  })
  return { shape, at: hits.map(m => m.index) }
}

const maskedScript = text => stripSlashComments(text, { maskLiterals: true })

const frontShape = (text, file) => {
  if (kindOfFile(file) !== 'html') return maskedScript(text)
  let out = ''
  let pos = 0
  for (const m of text.matchAll(SCRIPT_BLOCK)) {
    out += blank(text.slice(pos, m.index)) + blank(m[1]) + maskedScript(m[2]) + blank(m[3])
    pos = m.index + m[0].length
  }
  return out + blank(text.slice(pos))
}

const frontHits = (text, file) => {
  const shape = frontShape(text, file)
  return { shape, at: [...quietCatches(shape), ...quietPromises(shape)] }
}

export function swallowedLines(text, file) {
  const source = text.replace(/\r\n/g, '\n')
  const { shape, at } = file.endsWith('.rs') ? rustHits(source) : frontHits(source, file)
  return at.sort((a, b) => a - b).map(i => shape.slice(0, i).split('\n').length)
}

function countFiles(root, files) {
  const out = {}
  for (const file of files) {
    let text
    try { text = fs.readFileSync(path.join(root, file), 'utf8') } catch (e) { if (e.code === 'ENOENT') continue; throw e }
    const n = swallowedLines(text, file).length
    if (n > 0) out[file] = n
  }
  return out
}

export const scanSwallowed = (repoDir = repoRoot, options = {}) => countFiles(repoDir, scannedFiles(repoDir, options).filter(isScannedForSwallow))

export function scanSwallowedAt(repoDir, ref) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swallow-base-'))
  try {
    const tar = execFileSync('git', ['archive', '--format=tar', ref, '--', 'app/ui', 'app/src-tauri/src'], { cwd: repoDir, maxBuffer: 1 << 29, stdio: ['ignore', 'pipe', 'ignore'] })
    execFileSync('tar', ['-xf', '-', '-C', tmp], { input: tar, stdio: ['pipe', 'ignore', 'ignore'] })
    const files = fs.readdirSync(tmp, { recursive: true }).map(f => f.split(path.sep).join('/')).filter(f => isScannedFile(f) && isScannedForSwallow(f)).sort()
    return countFiles(tmp, files)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

export function baselineAt(repoDir, ref) {
  const exempt = existsAt(repoDir, ref, SWALLOW_BASELINE_GIT) ? JSON.parse(showAt(repoDir, ref, SWALLOW_BASELINE_GIT)).exempt ?? {} : {}
  const files = {}
  for (const [file, n] of Object.entries(scanSwallowedAt(repoDir, ref))) {
    const left = n - (exempt[file]?.count ?? 0)
    if (left > 0) files[file] = left
  }
  return files
}

export const readSwallowBaseline = (file = SWALLOW_BASELINE) => JSON.parse(fs.readFileSync(file, 'utf8'))

export function compareSwallowed({ files = {}, exempt = {} }, cur) {
  const allowed = { ...files }
  for (const [file, e] of Object.entries(exempt)) allowed[file] = (allowed[file] ?? 0) + e.count
  return compareComments(allowed, cur)
}

export const badExempt = (exempt = {}) => Object.entries(exempt)
  .filter(([, e]) => !Number.isInteger(e?.count) || e.count < 1 || String(e?.why ?? '').trim().length < MIN_WHY)
  .map(([file]) => file)

const sorted = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

export function swallowBaselineText(cur, exempt = {}) {
  const files = {}
  for (const [file, n] of Object.entries(cur)) {
    const left = n - (exempt[file]?.count ?? 0)
    if (left > 0) files[file] = left
  }
  return JSON.stringify({
    note: '吞掉錯誤而沒記 log 的處數（前端：空的 catch 與只回空值的 catch、.catch 或 .then 第二個參數回空的同類寫法；Rust：let _ = 或 _ = 丟掉呼叫結果）。files 是舊帳，只准減少。確實不用記的寫在 exempt：{ "檔": { "count": 處數, "why": "原因" } }。重新產生：node ci/swallowed-errors.mjs --update',
    exempt: sorted(exempt),
    files: sorted(files),
  }, null, 2) + '\n'
}

export const explainSwallowed = (worse, repoDir = repoRoot) => worse.map(({ file, now, allowed }) => {
  const at = swallowedLines(fs.readFileSync(path.join(repoDir, file), 'utf8'), file)
  return `${file}：現在 ${now} 處吞掉錯誤，基準加豁免 ${allowed} 處；這個檔裡在第 ${at.join('、')} 行`
}).join('\n')

if (isMainScript(import.meta.url)) {
  const updating = process.argv.includes('--update')
  const cur = scanSwallowed(repoRoot, { trackedOnly: updating })
  const total = Object.values(cur).reduce((a, b) => a + b, 0)
  if (updating) {
    const exempt = fs.existsSync(SWALLOW_BASELINE) ? readSwallowBaseline().exempt ?? {} : {}
    writeFileDeep(SWALLOW_BASELINE, swallowBaselineText(cur, exempt))
    console.log(`已更新 ${path.relative(process.cwd(), SWALLOW_BASELINE)}：${Object.keys(cur).length} 個檔案，共 ${total} 處`)
  } else {
    for (const [file, n] of Object.entries(cur).sort((a, b) => b[1] - a[1])) console.log(String(n).padStart(5), file)
    console.log(`共 ${Object.keys(cur).length} 個檔案，${total} 處`)
  }
}
