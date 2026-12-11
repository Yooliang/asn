import fs from 'node:fs'
import path from 'node:path'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { isRustTestFile, maskRust, rustProd } from '../app/test/helpers/hint-registry-scan.mjs'
import { STRIP, compareComments, kindOfFile, scannedFiles } from './comment-lines.mjs'

export const SWALLOW_BASELINE = path.join(repoRoot, 'app', 'test', 'golden', 'swallowed-errors.json')
export const SWALLOW_BASELINE_GIT = 'app/test/golden/swallowed-errors.json'
export const SWALLOW_UPDATE_CMD = 'node ci/swallowed-errors.mjs --update'
export const SWALLOW_HOW = '怎麼辦：在吞掉的地方記一行 log；確實不用記的，在基準檔的 exempt 欄寫這個檔的處數（count）與原因（why）。'
export const MIN_WHY = 6

const FRONT = /^app\/ui\/.*\.(?:js|mjs|html)$/
const RUST = /^app\/src-tauri\/src\/.*\.rs$/
const RUST_TEST_PATH = /\/tests\/|\/testsupport\.rs$/

const EMPTY_BLOCK = /\bcatch\s*(?:\([^()]*\)\s*)?\{[\s;]*\}/g
const ARROW = String.raw`(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>`
const NOTHING = String.raw`(?:\{[\s;]*\}|null\b|undefined\b|false\b|\[\s*\]|void 0\b)`
const NOOP_FN = String.raw`(?:async\s+)?function\s*\([^()]*\)\s*\{[\s;]*\}`
const QUIET_PROMISE = new RegExp(String.raw`\.catch\(\s*(?:${ARROW}\s*${NOTHING}|${NOOP_FN})\s*,?\s*\)`, 'g')
const LET_DROP = /\blet\s+_\s*(?::[^=;]*)?=(?!=)/g
const BARE_DROP = /(?:^|(?<=[;{}]))[ \t]*_\s*=(?![=>])/gm
const CALL = /[\w)\]>?]\s*\(|\w!\s*[([{]/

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

const frontHits = (text, file) => {
  const shape = STRIP[kindOfFile(file)](text)
  return { shape, at: [EMPTY_BLOCK, QUIET_PROMISE].flatMap(re => [...shape.matchAll(re)].map(m => m.index)) }
}

export function swallowedLines(text, file) {
  const source = text.replace(/\r\n/g, '\n')
  const { shape, at } = file.endsWith('.rs') ? rustHits(source) : frontHits(source, file)
  return at.sort((a, b) => a - b).map(i => shape.slice(0, i).split('\n').length)
}

export function scanSwallowed(repoDir = repoRoot, options = {}) {
  const out = {}
  for (const file of scannedFiles(repoDir, options).filter(isScannedForSwallow)) {
    let text
    try { text = fs.readFileSync(path.join(repoDir, file), 'utf8') } catch (e) { if (e.code === 'ENOENT') continue; throw e }
    const n = swallowedLines(text, file).length
    if (n > 0) out[file] = n
  }
  return out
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
    note: '吞掉錯誤而沒記 log 的處數（前端：空的 catch、.catch 回空的同類寫法；Rust：let _ = 或 _ = 丟掉呼叫結果）。files 是舊帳，只准減少。確實不用記的寫在 exempt：{ "檔": { "count": 處數, "why": "原因" } }。重新產生：node ci/swallowed-errors.mjs --update',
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
