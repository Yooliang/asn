import fs from 'node:fs'
import path from 'node:path'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot, root, uiDir } from '../build/lib/root.mjs'
import { STRIP, baselineGrowth, changedSince, renamedSince } from './comment-lines.mjs'
import { existsAt, gitAt, resolveBaseRef, showAt } from '../app/test/helpers/pr-base.mjs'
import { applyAllowlist, excludeAllowlisted, readAllowlist } from './chinese-allowlist.mjs'

export const BASELINE = path.join(root, 'test', 'golden', 'ui-chinese-baseline.json')
export const NOTE = '畫面（app/ui）每個檔「不是註解、含中文的程式行」數，只准減少：把句子搬進字串表之後，用 node ../ci/ui-chinese-ratchet.mjs --update 把基準降下來；新的寫死中文不准加進基準，請改走字串表的 t()；改名沿用舊路徑的基準；拆檔搬到新檔的每一行中文，都要是這張 PR 從原檔刪掉的舊行（逐行對照，對不到的照樣紅），不能拿別處少掉的行數換新的寫死中文。規則見 #6543'
export const EXCLUDED = Object.freeze(['app/ui/lib/i18n/catalog.mjs', 'app/ui/lib/voice/s2t-table.mjs'])
export const CONTENT_DIRS = Object.freeze(['app/ui/lib/settings/guides/'])
const skipped = file => EXCLUDED.includes(file) || CONTENT_DIRS.some(dir => file.startsWith(dir))
const SKIP_DIRS = new Set(['vendor', 'node_modules'])
const KIND_BY_EXT = Object.freeze({ '.mjs': 'js', '.js': 'js', '.html': 'html' })
export const CHINESE = /[\p{Script=Han}\p{Script=Bopomofo}]/u

export function chineseLines(text, ext) {
  const kind = KIND_BY_EXT[ext]
  if (!kind) return []
  const stripped = STRIP[kind](String(text).replace(/\r\n/g, '\n'))
  return stripped.split('\n').map(line => line.trim()).filter(line => CHINESE.test(line))
}

export const countChineseLines = (text, ext) => chineseLines(text, ext).length

const walk = (dir, out = [], top = true) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!(top && SKIP_DIRS.has(entry.name))) walk(path.join(dir, entry.name), out, false)
    } else if (KIND_BY_EXT[path.extname(entry.name)]) out.push(path.join(dir, entry.name))
  }
  return out
}

export function scanUiChinese(dir = uiDir, entries = readAllowlist()) {
  const linesByFile = {}
  let scanned = 0
  for (const abs of walk(dir).sort()) {
    const rel = path.relative(repoRoot, abs).split(path.sep).join('/')
    if (skipped(rel)) continue
    scanned++
    const lines = chineseLines(fs.readFileSync(abs, 'utf8'), path.extname(abs))
    if (lines.length > 0) linesByFile[rel] = lines
  }
  const { files, errors } = applyAllowlist(entries, linesByFile, file => file.startsWith('app/ui/'))
  return { files, scanned, allowlistErrors: errors }
}

export function readBaseline(file = BASELINE) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).files
}

export function baselineText(files, note = NOTE) {
  const sorted = Object.fromEntries(Object.entries(files).filter(([, n]) => n > 0).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return `${JSON.stringify({ note, files: sorted }, null, 2)}\n`
}

export function compareCounts(baseline, current, renames = new Map(), moved = {}) {
  const worse = []
  const better = []
  for (const [file, now] of Object.entries(current)) {
    if (file in baseline) {
      if (now > baseline[file]) worse.push({ file, now, allowed: baseline[file] })
    } else if (renames.has(file)) {
      const allowed = baseline[renames.get(file)] ?? 0
      if (now > allowed) worse.push({ file, now, allowed })
    } else if (now > (moved[file] ?? 0)) worse.push({ file, now, allowed: moved[file] ?? 0 })
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    const now = current[file] ?? 0
    if (now < allowed) better.push({ file, allowed, now })
  }
  return { worse, better }
}

export function shrinkBaseline(baseline, current, renames = new Map(), moved = {}) {
  const next = {}
  for (const [file, n] of Object.entries(baseline)) {
    const kept = Math.min(n, current[file] ?? 0)
    if (kept > 0) next[file] = kept
  }
  for (const [file, from] of renames) {
    if (file in baseline || !(from in baseline)) continue
    const kept = Math.min(baseline[from], current[file] ?? 0)
    if (kept > 0) next[file] = kept
  }
  for (const [file, now] of Object.entries(current)) {
    if (file in next || file in baseline || renames.has(file)) continue
    const kept = Math.min(now, moved[file] ?? 0)
    if (kept > 0) next[file] = kept
  }
  return next
}

export const nextBaseline = (baseline, current, renames = new Map(), introducing = false, moved = {}) =>
  introducing ? { ...current } : shrinkBaseline(baseline, current, renames, moved)

export function matchedMovedLines(deletedLines, newFileLines) {
  const pool = new Map()
  for (const line of deletedLines) pool.set(line, (pool.get(line) ?? 0) + 1)
  const matched = {}
  for (const file of Object.keys(newFileLines).sort()) {
    let n = 0
    for (const line of newFileLines[file]) {
      if ((pool.get(line) ?? 0) > 0) { pool.set(line, pool.get(line) - 1); n++ }
    }
    if (n > 0) matched[file] = n
  }
  return matched
}

const UI_SCOPE = {
  dir: 'app/ui',
  counted: file => !!KIND_BY_EXT[path.posix.extname(file)] && !skipped(file)
    && !file.startsWith('app/ui/vendor/') && !file.startsWith('app/ui/node_modules/'),
  linesOf: (text, file) => excludeAllowlisted(file, chineseLines(text, path.posix.extname(file)), readAllowlist()).lines,
}

export function movedLinesSince(repoDir, ref, baseline, current, renames = new Map(), scope = UI_SCOPE) {
  const targets = Object.keys(current).filter(file => !(file in baseline) && !renames.has(file) && current[file] > 0)
  if (!targets.length) return {}
  const targetSet = new Set(targets)
  const renamedFrom = new Map([...renames].map(([file, from]) => [from, file]))
  const deleted = []
  const gone = gitAt(repoDir, ['-c', 'core.quotepath=off', 'diff', '--name-only', '-z', '--diff-filter=D', ref, '--', scope.dir])
    .split('\0').filter(Boolean)
  const baseFiles = [...new Set([...changedSince(repoDir, ref).map(e => e.from), ...gone])]
  for (const file of baseFiles) {
    if (!scope.counted(file)) continue
    const nowFile = renamedFrom.get(file) ?? file
    if (targetSet.has(nowFile)) continue
    if (!existsAt(repoDir, ref, file)) continue
    const before = scope.linesOf(showAt(repoDir, ref, file), file)
    if (!before.length) continue
    const abs = path.join(repoDir, nowFile)
    const after = fs.existsSync(abs) ? scope.linesOf(fs.readFileSync(abs, 'utf8'), nowFile) : []
    const left = new Map()
    for (const line of after) left.set(line, (left.get(line) ?? 0) + 1)
    for (const line of before) {
      if ((left.get(line) ?? 0) > 0) left.set(line, left.get(line) - 1)
      else deleted.push(line)
    }
  }
  const newFileLines = {}
  for (const file of targets) {
    const abs = path.join(repoDir, file)
    newFileLines[file] = fs.existsSync(abs) ? scope.linesOf(fs.readFileSync(abs, 'utf8'), file) : []
  }
  return matchedMovedLines(deleted, newFileLines)
}

export function addedSinceBase(base, head, renames = new Map(), moved = {}) {
  const { grew, added } = baselineGrowth(base, head, renames)
  const files = grew.map(({ file }) => file)
  for (const file of added) if (head[file] > (moved[file] ?? 0)) files.push(file)
  return files.sort()
}

export const UPDATE_CMD = 'node ../ci/ui-chinese-ratchet.mjs --update'

export const explainWorse = (worse, hint = '新句子請搬進字串表、用 t() 查，不要加進基準') => worse.length
  ? `這些檔寫死的中文變多了（${hint}）：\n${worse.map(({ file, now, allowed }) => `  ${file}：現在 ${now} 行，基準 ${allowed} 行`).join('\n')}`
  : ''

export const explainBetter = (better, cmd = UPDATE_CMD) => better.length
  ? `這些檔寫死的中文已經變少，基準要跟著降（在 app 資料夾跑 ${cmd}）：\n${better.map(({ file, allowed, now }) => `  ${file}：基準 ${allowed} 行，現在 ${now} 行`).join('\n')}`
  : ''

function main(args) {
  const { files, scanned, allowlistErrors } = scanUiChinese()
  if (allowlistErrors.length) { console.error(allowlistErrors.join('\n')); process.exit(1) }
  const total = Object.values(files).reduce((a, b) => a + b, 0)
  if (args.includes('--init')) {
    if (fs.existsSync(BASELINE)) { console.error('基準檔已經存在，不重建；之後只准用 --update 往下降'); process.exit(2) }
    writeFileDeep(BASELINE, baselineText(files))
    console.log(`基準已建立：${Object.keys(files).length} 個檔、共 ${total} 行`)
    return
  }
  if (args.includes('--update')) {
    const { ref } = resolveBaseRef(repoRoot)
    const renames = ref ? renamedSince(repoRoot, ref) : new Map()
    const introducing = !!ref && !existsAt(repoRoot, ref, 'app/test/golden/ui-chinese-baseline.json')
    const baseline = readBaseline()
    const moved = ref && !introducing ? movedLinesSince(repoRoot, ref, baseline, files, renames) : {}
    const shrunk = nextBaseline(baseline, files, renames, introducing, moved)
    writeFileDeep(BASELINE, baselineText(shrunk))
    console.log(`基準已降：${Object.keys(shrunk).length} 個檔、共 ${Object.values(shrunk).reduce((a, b) => a + b, 0)} 行`)
    return
  }
  if (args.length) { console.error(`不認得的參數：${args.join(' ')}（可用 --update、--init）`); process.exit(2) }
  for (const [file, n] of Object.entries(files).sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(String(n).padStart(6), file)
  console.log(`掃了 ${scanned} 個檔，${Object.keys(files).length} 個檔有寫死的中文，共 ${total} 行`)
}

if (isMainScript(import.meta.url)) main(process.argv.slice(2))
