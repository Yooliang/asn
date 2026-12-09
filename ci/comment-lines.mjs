import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { rustNoComments } from '../app/test/helpers/hint-registry-scan.mjs'
import {
  stripCssComments, stripHashComments, stripHtmlComments, stripHtmlStyleComments, stripSlashComments, stripSqlComments, stripXmlComments,
} from '../app/test/helpers/name-key-strip.mjs'

export const COMMENT_BASELINE = path.join(repoRoot, 'app', 'test', 'golden', 'comment-lines-baseline.json')
export const COMMENT_BASELINE_GIT = 'app/test/golden/comment-lines-baseline.json'
export const COMMENT_UPDATE_CMD = 'node ci/comment-lines.mjs --update'

const KIND_BY_EXT = Object.freeze({
  '.mjs': 'js', '.js': 'js', '.cjs': 'js', '.ts': 'js', '.tsx': 'js',
  '.rs': 'rs', '.kt': 'kt', '.kts': 'kt', '.gradle': 'kt', '.sql': 'sql',
  '.html': 'html', '.css': 'css', '.xml': 'xml', '.svg': 'xml',
  '.sh': 'sh', '.bash': 'sh', '.yml': 'yml', '.yaml': 'yml', '.toml': 'toml', '.py': 'py', '.properties': 'props', '.pro': 'props',
  '.service': 'unit', '.nsh': 'unit',
})

export const UNSCANNED_EXT = Object.freeze([
  '.json', '.jsonl', '.txt', '.md', '.lock', '.sig', '.pub', '.xz', '.jar', '.exe', '.bat',
  '.png', '.webp', '.ico', '.gitignore', '.gitattributes', '.firebaserc', '.editorconfig',
])

const STRIP = Object.freeze({
  js: text => stripSlashComments(text),
  kt: text => stripSlashComments(text, { regex: false }),
  rs: rustNoComments,
  sql: stripSqlComments,
  html: text => stripHtmlStyleComments(stripHtmlComments(text)),
  css: stripCssComments,
  xml: stripXmlComments,
  sh: text => stripHashComments(text, 'sh'),
  yml: text => stripHashComments(text, 'yml'),
  toml: text => stripHashComments(text, 'toml'),
  py: text => stripHashComments(text, 'py'),
  props: text => stripHashComments(text, 'props'),
  unit: text => stripHashComments(text, 'unit'),
})

export const SKIPPED_PATHS = /(?:^|\/)(?:vendor|node_modules|target)\/|\.min\.js$|^archive\/|^docs\/|^patches\//

export const TOOL_GENERATED = Object.freeze([
  'app/src-tauri/gen/android/buildSrc/',
  'app/src-tauri/gen/android/gradle/',
  'app/src-tauri/gen/android/gradle.properties',
  'app/src-tauri/gen/android/settings.gradle',
  'app/src-tauri/gen/android/app/proguard-rules.pro',
  'app/src-tauri/gen/android/app/src/main/res/values/themes.xml',
  'app/src-tauri/gen/android/app/src/main/res/values-night/themes.xml',
])

export const isToolGenerated = file => TOOL_GENERATED.some(p => (p.endsWith('/') ? file.startsWith(p) : file === p))

const DIRECTIVE = /^(?:@ts-(?:ignore|expect-error|nocheck|check)\b|eslint-(?:disable|enable|env)\b|deno-lint-ignore\b|SPDX-License-Identifier:|<reference\s)/
const MARKERS = /^\s*(?:\/\/[\/!]?|\/\*[*!]?|\*+\/?|#|--|<!--|;|!)\s*/

export const kindOfFile = file => KIND_BY_EXT[path.posix.extname(file)] ?? null
export const isScannedFile = file => kindOfFile(file) !== null && !SKIPPED_PATHS.test(file) && !isToolGenerated(file)

const commentPart = (line, stripped) => {
  let from = 0
  while (from < line.length && line[from] === stripped[from]) from++
  let to = line.length
  while (to > from && line[to - 1] === stripped[to - 1]) to--
  return line.slice(from, to)
}

const bareText = body => body.replace(MARKERS, '').replace(/\s*(?:\*\/|-->)\s*$/, '').trim()

const isDirective = (body, index) =>
  DIRECTIVE.test(bareText(body)) || (index === 0 && /^\s*#!/.test(body)) || (index <= 1 && /^\s*#.*coding[:=]/.test(body))

export function commentLines(text, kind) {
  const source = text.replace(/\r\n/g, '\n')
  const stripped = STRIP[kind](source)
  const before = source.split('\n')
  const after = stripped.split('\n')
  const found = []
  for (let i = 0; i < before.length; i++) {
    if (before[i] === after[i]) continue
    const body = commentPart(before[i], after[i])
    if (!isDirective(body, i)) found.push({ line: i + 1, text: bareText(body) })
  }
  return found
}

export const countCommentLines = (text, kind) => commentLines(text, kind).length

const gitFiles = (repoDir, trackedOnly) => execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-z', '--cached', ...(trackedOnly ? [] : ['--others', '--exclude-standard'])], {
  cwd: repoDir, encoding: 'utf8', maxBuffer: 1 << 28,
}).split('\0').filter(Boolean)

export const scannedFiles = (repoDir = repoRoot, { trackedOnly = false } = {}) => [...new Set(gitFiles(repoDir, trackedOnly))].filter(isScannedFile).sort()

const readText = (repoDir, file) => {
  try { return fs.readFileSync(path.join(repoDir, file), 'utf8') } catch (e) { if (e.code === 'ENOENT') return null; throw e }
}

export function scanComments(repoDir = repoRoot, options = {}) {
  const out = {}
  for (const file of scannedFiles(repoDir, options)) {
    const text = readText(repoDir, file)
    if (text === null) continue
    const n = countCommentLines(text, kindOfFile(file))
    if (n > 0) out[file] = n
  }
  return out
}

export const readCommentBaseline = (file = COMMENT_BASELINE) => JSON.parse(fs.readFileSync(file, 'utf8')).files

export function commentBaselineText(files) {
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return JSON.stringify({
    note: '程式檔裡「有註釋的行」的行數（整行註釋、程式後面的行尾註釋各算一行；字串裡的 // 不算）。只准減少，不准增加，也不准有註釋的新檔案；理由寫在 PR 說明與議題，不寫在程式裡。重新產生：node ci/comment-lines.mjs --update',
    files: sorted,
  }, null, 2) + '\n'
}

export function compareComments(base, cur) {
  const worse = []
  const better = []
  for (const [file, now] of Object.entries(cur)) {
    const allowed = base[file] ?? 0
    if (now > allowed) worse.push({ file, now, allowed, isNew: !(file in base) })
  }
  for (const [file, allowed] of Object.entries(base)) {
    const now = cur[file] ?? 0
    if (now < allowed) better.push({ file, allowed, now })
  }
  return { worse, better }
}

export function renamedSince(repoDir, ref) {
  const parts = execFileSync('git', ['-c', 'core.quotepath=off', 'diff', '-M', '--name-status', '-z', '--diff-filter=R', ref], {
    cwd: repoDir, encoding: 'utf8', maxBuffer: 1 << 28,
  }).split('\0').filter(Boolean)
  const renames = new Map()
  for (let i = 0; i + 2 < parts.length; i += 3) renames.set(parts[i + 2], parts[i + 1])
  return renames
}

export function baselineGrowth(oldBase, newBase, renames = new Map()) {
  const total = files => Object.values(files).reduce((a, b) => a + b, 0)
  const grew = []
  const added = []
  for (const [file, now] of Object.entries(newBase)) {
    if (file in oldBase) {
      if (now > oldBase[file]) grew.push({ file, was: oldBase[file], now })
    } else if (renames.has(file)) {
      const from = renames.get(file)
      const was = oldBase[from] ?? 0
      if (now > was) grew.push({ file, was, now, from })
    } else added.push(file)
  }
  return { grew, added, totalWas: total(oldBase), totalNow: total(newBase) }
}

export function explainWorse(worse, repoDir = repoRoot) {
  return worse.map(({ file, now, allowed, isNew }) => {
    const text = readText(repoDir, file)
    const rows = text === null ? [] : commentLines(text, kindOfFile(file)).slice(0, 6).map(r => `    第 ${r.line} 行：${r.text.slice(0, 60)}`)
    return [`${file}：現在 ${now} 行有註釋，基準 ${allowed} 行${isNew ? '（新檔案）' : ''}`, ...rows].join('\n')
  }).join('\n')
}

if (isMainScript(import.meta.url)) {
  const args = process.argv.slice(2)
  const lineAt = args.indexOf('--lines')
  if (lineAt >= 0) {
    const file = args[lineAt + 1]
    const kind = kindOfFile(file)
    if (!kind) { console.error(`不掃這種檔案：${file}`); process.exit(2) }
    const text = readText(repoRoot, file)
    if (text === null) { console.error(`找不到檔案：${file}`); process.exit(2) }
    for (const r of commentLines(text, kind)) console.log(String(r.line).padStart(6), r.text)
  } else {
    const updating = args.includes('--update')
    const cur = scanComments(repoRoot, { trackedOnly: updating })
    const total = Object.values(cur).reduce((a, b) => a + b, 0)
    if (updating) {
      writeFileDeep(COMMENT_BASELINE, commentBaselineText(cur))
      console.log(`已更新 ${path.relative(process.cwd(), COMMENT_BASELINE)}：${Object.keys(cur).length} 個檔案，共 ${total} 行有註釋`)
    } else {
      const byKind = {}
      for (const [file, n] of Object.entries(cur)) {
        const k = kindOfFile(file)
        byKind[k] ??= { files: 0, lines: 0 }
        byKind[k].files++
        byKind[k].lines += n
      }
      for (const [k, v] of Object.entries(byKind).sort((a, b) => b[1].lines - a[1].lines)) console.log(k.padEnd(6), String(v.files).padStart(5), '個檔', String(v.lines).padStart(7), '行')
      for (const [file, n] of Object.entries(cur).sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(String(n).padStart(6), file)
      console.log(`共 ${Object.keys(cur).length} 個檔案，${total} 行有註釋`)
    }
  }
}
