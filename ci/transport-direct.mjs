import fs from 'node:fs'
import path from 'node:path'
import { stripHtmlComments, stripSlashComments } from '../app/test/helpers/name-key-strip.mjs'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, root, uiDir } from '../build/lib/root.mjs'

export const BASELINE = path.join(root, 'test', 'golden', 'transport-direct-baseline.json')
export const BARE = '(bare)'
export const UPDATE_CMD = 'node ../ci/transport-direct.mjs --update'
export const DIRECT_NAMES = Object.freeze(['mailTransport', 'desktopExtras'])
const NOTE = '電腦直送 transport 的點：檔案 → 方法 → 處數。只准減少；新增請改走 transportsFor 的組，不准加進基準。重新產生（只減不增）：' + UPDATE_CMD

export const stripComments = (text, isHtml = false) => isHtml
  ? stripHtmlComments(text)
  : stripSlashComments(text).replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ''))

const IMPORT_RE = /import\s*\{([^}]*)\}\s*from\s*['"][^'"]*\btauri\.mjs['"]/g
const FORBIDDEN = [
  [/import\s*\*\s*as\s+\w+\s+from\s*['"][^'"]*\btauri\.mjs['"]/, 'import * as … from tauri.mjs'],
  [/\bimport\s*\(\s*['"`][^'"`]*\btauri\.mjs/, '動態 import() tauri.mjs'],
  [/\bexport\s*(?:\{[^}]*\}|\*)\s*from\s*['"][^'"]*\btauri\.mjs['"]/, 'export … from tauri.mjs（中介再匯出）'],
]

const NAMED = new RegExp(String.raw`(?<![\w$])(${DIRECT_NAMES.join('|')})(?![\w$])(?:\s+as\s+([\w$]+))?`, 'g')

export function countDirect(text, relPath = 'x.mjs') {
  const isHtml = /\.html$/.test(relPath)
  const src = stripComments(text, isHtml)
  const names = isHtml ? ['transport', ...DIRECT_NAMES] : []
  const spans = []
  for (const m of src.matchAll(IMPORT_RE)) {
    const found = [...m[1].matchAll(NAMED)].map(x => x[2] || x[1])
    if (!found.length) continue
    names.push(...found)
    spans.push([m.index, m.index + m[0].length])
  }
  if (!names.length) return {}
  const re = new RegExp(String.raw`(?<![-\w'/$]|(?<!\.\.)\.)(?:${names.map(n => n.replaceAll('$', '\\$')).join('|')})(?![\w$])(?:\s*\??\.\s*(\w+))?`, 'g')
  const out = {}
  for (const m of src.matchAll(re)) {
    if (spans.some(([a, b]) => m.index >= a && m.index < b)) continue
    const key = m[1] || BARE
    out[key] = (out[key] || 0) + 1
  }
  return out
}

export function forbiddenUses(text) {
  const src = stripComments(text)
  return FORBIDDEN.filter(([re]) => re.test(src)).map(([, what]) => what)
}

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
const inScope = rel => /\.(mjs|js|html)$/.test(rel) && rel !== 'lib/core/tauri.mjs' && !rel.startsWith('shells/')

/** 掃 app/ui：回 { files: { 相對路徑: { 方法: 次數 } }, forbidden: [ '檔：說明' ], scanned: 掃的檔數 }（鍵排序固定） */
export function scanDirect(dir = uiDir) {
  const files = {}, forbidden = []
  let scanned = 0
  for (const f of walk(dir).sort()) {
    const rel = path.relative(dir, f).split(path.sep).join('/')
    if (!inScope(rel)) continue
    scanned++
    const text = fs.readFileSync(f, 'utf8')
    for (const what of forbiddenUses(text)) forbidden.push(`${rel}：${what}`)
    const counts = countDirect(text, rel)
    if (Object.keys(counts).length) files[rel] = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  }
  return { files, forbidden, scanned }
}

export const totalOf = files => Object.values(files).reduce((a, o) => a + Object.values(o).reduce((x, y) => x + y, 0), 0)

export function readBaseline(file = BASELINE) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).files
}

export function baselineText(files) {
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([f, o]) => [f, Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))]))
  return JSON.stringify({ note: NOTE, files: sorted }, null, 2) + '\n'
}

/** 比對基準與現況：worse＝增加（含新檔、新方法）；better＝基準有但現況已少或沒了；每筆 { file, method, base, now } */
export function compareDirect(base, cur) {
  const worse = [], better = []
  for (const [f, o] of Object.entries(cur)) for (const [m, n] of Object.entries(o)) {
    const b = base[f]?.[m] ?? 0
    if (n > b) worse.push({ file: f, method: m, base: b, now: n })
  }
  for (const [f, o] of Object.entries(base)) for (const [m, b] of Object.entries(o)) {
    const n = cur[f]?.[m] ?? 0
    if (n < b) better.push({ file: f, method: m, base: b, now: n })
  }
  return { worse, better }
}

/** 基準縮成「基準 ∩ 現況」：每格取較小值、現況沒有的刪掉；絕不會加 */
export function shrinkBaseline(base, cur) {
  const out = {}
  for (const [f, o] of Object.entries(base)) for (const [m, b] of Object.entries(o)) {
    const n = Math.min(b, cur[f]?.[m] ?? 0)
    if (n > 0) (out[f] ??= {})[m] = n
  }
  return out
}

/** headFiles 比 baseFiles 多出來的格（鍵或次數比 base 大）；空陣列＝是子集 */
export function addedSinceBase(baseFiles, headFiles) {
  const added = []
  for (const [f, o] of Object.entries(headFiles)) for (const [m, n] of Object.entries(o)) {
    const b = baseFiles[f]?.[m] ?? 0
    if (n > b) added.push(`${f} ${m}：${b} → ${n}`)
  }
  return added
}

if (isMainScript(import.meta.url)) {
  const cur = scanDirect()
  if (process.argv.includes('--update')) {
    const next = shrinkBaseline(readBaseline(), cur.files)
    writeFileDeep(BASELINE, baselineText(next))
    console.log(`已更新 ${path.relative(process.cwd(), BASELINE)}：${Object.keys(next).length} 個檔案，共 ${totalOf(next)} 處`)
  } else if (process.argv.includes('--init')) {
    if (fs.existsSync(BASELINE)) { console.error('基準檔已存在；之後只能用 --update 縮減'); process.exit(1) }
    writeFileDeep(BASELINE, baselineText(cur.files))
    console.log(`已建立基準：${Object.keys(cur.files).length} 個檔案，共 ${totalOf(cur.files)} 處`)
  } else {
    for (const [f, o] of Object.entries(cur.files)) {
      console.log(f)
      for (const [m, n] of Object.entries(o)) console.log('   ', String(n).padStart(2), m)
    }
    for (const x of cur.forbidden) console.log('禁止的拿法：', x)
    console.log(`共 ${Object.keys(cur.files).length} 個檔案，${totalOf(cur.files)} 處（掃了 ${cur.scanned} 個檔）`)
  }
}
