import fs from 'node:fs'
import path from 'node:path'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot, root, uiDir } from '../build/lib/root.mjs'
import { STRIP } from './comment-lines.mjs'

export const BASELINE = path.join(root, 'test', 'golden', 'ui-chinese-baseline.json')
export const NOTE = '畫面（app/ui）每個檔「不是註解、含中文的程式行」數，只准減少：把句子搬進字串表之後，用 node ../ci/ui-chinese-ratchet.mjs --update 把基準降下來；新的寫死中文不准加進基準，請改走字串表的 t()。規則見 #6543'
export const EXCLUDED = Object.freeze(['app/ui/lib/i18n/catalog.mjs', 'app/ui/lib/voice/s2t-table.mjs'])
const SKIP_DIRS = new Set(['vendor', 'node_modules'])
const KIND_BY_EXT = Object.freeze({ '.mjs': 'js', '.js': 'js', '.html': 'html' })
const CHINESE = /[\p{Script=Han}\p{Script=Bopomofo}]/u

export function countChineseLines(text, ext) {
  const kind = KIND_BY_EXT[ext]
  if (!kind) return 0
  const stripped = STRIP[kind](String(text).replace(/\r\n/g, '\n'))
  return stripped.split('\n').filter(line => CHINESE.test(line)).length
}

const walk = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), out)
    } else if (KIND_BY_EXT[path.extname(entry.name)]) out.push(path.join(dir, entry.name))
  }
  return out
}

export function scanUiChinese(dir = uiDir) {
  const files = {}
  let scanned = 0
  for (const abs of walk(dir).sort()) {
    const rel = path.relative(repoRoot, abs).split(path.sep).join('/')
    if (EXCLUDED.includes(rel)) continue
    scanned++
    const n = countChineseLines(fs.readFileSync(abs, 'utf8'), path.extname(abs))
    if (n > 0) files[rel] = n
  }
  return { files, scanned }
}

export function readBaseline(file = BASELINE) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).files
}

export function baselineText(files) {
  const sorted = Object.fromEntries(Object.entries(files).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)))
  return `${JSON.stringify({ note: NOTE, files: sorted }, null, 2)}\n`
}

export function compareCounts(baseline, current) {
  const worse = []
  const better = []
  for (const [file, now] of Object.entries(current)) {
    const allowed = baseline[file] ?? 0
    if (now > allowed) worse.push({ file, now, allowed })
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    const now = current[file] ?? 0
    if (now < allowed) better.push({ file, allowed, now })
  }
  return { worse, better }
}

export const shrinkBaseline = (baseline, current) =>
  Object.fromEntries(Object.entries(baseline).map(([file, n]) => [file, Math.min(n, current[file] ?? 0)]).filter(([, n]) => n > 0))

export const addedSinceBase = (base, head) =>
  Object.entries(head).filter(([file, n]) => n > (base[file] ?? 0)).map(([file]) => file).sort()

export const UPDATE_CMD = 'node ../ci/ui-chinese-ratchet.mjs --update'

export const explainWorse = worse => worse.length
  ? `這些檔寫死的中文變多了（新句子請搬進字串表、用 t() 查，不要加進基準）：\n${worse.map(({ file, now, allowed }) => `  ${file}：現在 ${now} 行，基準 ${allowed} 行`).join('\n')}`
  : ''

export const explainBetter = better => better.length
  ? `這些檔寫死的中文已經變少，基準要跟著降（在 app 資料夾跑 ${UPDATE_CMD}）：\n${better.map(({ file, allowed, now }) => `  ${file}：基準 ${allowed} 行，現在 ${now} 行`).join('\n')}`
  : ''

function main(args) {
  const { files, scanned } = scanUiChinese()
  const total = Object.values(files).reduce((a, b) => a + b, 0)
  if (args.includes('--init')) {
    if (fs.existsSync(BASELINE)) { console.error('基準檔已經存在，不重建；之後只准用 --update 往下降'); process.exit(2) }
    writeFileDeep(BASELINE, baselineText(files))
    console.log(`基準已建立：${Object.keys(files).length} 個檔、共 ${total} 行`)
    return
  }
  if (args.includes('--update')) {
    const shrunk = shrinkBaseline(readBaseline(), files)
    writeFileDeep(BASELINE, baselineText(shrunk))
    console.log(`基準已降：${Object.keys(shrunk).length} 個檔、共 ${Object.values(shrunk).reduce((a, b) => a + b, 0)} 行`)
    return
  }
  if (args.length) { console.error(`不認得的參數：${args.join(' ')}（可用 --update、--init）`); process.exit(2) }
  for (const [file, n] of Object.entries(files).sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(String(n).padStart(6), file)
  console.log(`掃了 ${scanned} 個檔，${Object.keys(files).length} 個檔有寫死的中文，共 ${total} 行`)
}

if (isMainScript(import.meta.url)) main(process.argv.slice(2))
