import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { rustNoComments } from '../app/test/helpers/rust-source-scan.mjs'
import { existsAt, gitAt, isMainPush, resolveBaseRef, showAt } from '../app/test/helpers/pr-base.mjs'
import {
  stripCssComments, stripHashComments, stripHtmlComments, stripHtmlStyleComments, stripSlashComments, stripSqlComments, stripXmlComments,
} from '../app/test/helpers/name-key-strip.mjs'

const KIND_BY_EXT = Object.freeze({
  '.mjs': 'js', '.js': 'js', '.cjs': 'js', '.ts': 'js', '.tsx': 'js',
  '.rs': 'rs', '.kt': 'kt', '.kts': 'kt', '.gradle': 'kt', '.sql': 'sql',
  '.html': 'html', '.css': 'css', '.xml': 'xml', '.svg': 'xml',
  '.sh': 'sh', '.bash': 'sh', '.yml': 'yml', '.yaml': 'yml', '.toml': 'toml', '.py': 'py', '.properties': 'props', '.pro': 'props',
  '.service': 'unit', '.nsh': 'unit',
})

export const UNSCANNED_EXT = Object.freeze([
  '.json', '.jsonl', '.txt', '.tsv', '.md', '.lock', '.sig', '.pub', '.xz', '.jar', '.exe', '.bat',
  '.png', '.jpg', '.webp', '.heic', '.woff', '.ico', '.gitignore', '.gitattributes', '.firebaserc', '.editorconfig',
])

export const STRIP = Object.freeze({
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

const LINT_RULE = '(?:@[\\w-]+\\/)?[\\w-]+(?:\\/[\\w-]+)*'
const LINT_RULES = `(?:\\s+${LINT_RULE}(?:\\s*,\\s*${LINT_RULE})*)?`
const DENO_RULE = '(?:[a-z0-9]+(?:-[a-z0-9]+)+|camelcase|eqeqeq)'
const SPDX_ID = '\\(*[A-Za-z0-9.+-]+\\)*'

const DIRECTIVE = new RegExp(`^(?:${[
  '@ts-(?:ignore|expect-error|nocheck|check)',
  `eslint-(?:disable(?:-next-line|-line)?|enable|env)${LINT_RULES}`,
  `deno-lint-ignore(?:-file)?(?:\\s+${DENO_RULE})*`,
  `SPDX-License-Identifier:\\s*${SPDX_ID}(?:\\s+(?:AND|OR|WITH)\\s+${SPDX_ID})*`,
  '<reference(?:\\s+(?:lib|types|path|no-default-lib|resolution-mode|preserve)="[\\w@./:-]*")+\\s*/>',
  '[A-Z]+(?: [A-Z]+)* PLUGIN\\. AUTO-GENERATED\\. DO NOT REMOVE\\.',
].join('|')})$`)
const SHEBANG = /^\s*#!\s*\/[\w./+-]+(?:\s+-[\w-]+)*(?:\s+[\w.+-]+)?(?:\s+-{1,2}[\w=.-]+)*\s*$/
const CODING = /^\s*#\s*(?:-\*-\s*coding[:=]\s*[\w.-]+\s*-\*-|coding[:=]\s*[\w.-]+)\s*$/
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
  DIRECTIVE.test(bareText(body)) || (index === 0 && SHEBANG.test(body)) || (index <= 1 && CODING.test(body))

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

export function commentCountOf(file, repoDir = repoRoot) {
  if (!isScannedFile(file)) return null
  const text = readText(repoDir, file)
  return text === null ? null : countCommentLines(text, kindOfFile(file))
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

export function changedSince(repoDir, ref) {
  const parts = execFileSync('git', ['-c', 'core.quotepath=off', 'diff', '-M', '--name-status', '-z', '--diff-filter=AMRT', ref], {
    cwd: repoDir, encoding: 'utf8', maxBuffer: 1 << 28,
  }).split('\0').filter(Boolean)
  const out = []
  for (let i = 0; i < parts.length;) {
    if (parts[i].startsWith('R')) { out.push({ file: parts[i + 2], from: parts[i + 1] }); i += 3 } else { out.push({ file: parts[i + 1], from: parts[i + 1] }); i += 2 }
  }
  const untracked = execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-z', '--others', '--exclude-standard'], {
    cwd: repoDir, encoding: 'utf8', maxBuffer: 1 << 28,
  }).split('\0').filter(Boolean)
  for (const file of untracked) out.push({ file, from: file })
  return out
}

export const renamedSince = (repoDir, ref) => new Map(changedSince(repoDir, ref).filter(e => e.from !== e.file).map(e => [e.file, e.from]))

export function growthBase(repoDir, env = process.env) {
  if (!isMainPush(env)) return resolveBaseRef(repoDir, env)
  try { gitAt(repoDir, ['rev-parse', '--verify', '--quiet', 'HEAD^1']); return { ref: 'HEAD^1' } } catch {
    return { skip: '推主線這一輪只抓了一層歷史，拿不到上一筆提交可以比（完整比對在「ASN Node 測試」那一支）' }
  }
}

export function commentGrowth(repoDir, ref) {
  const base = gitAt(repoDir, ['merge-base', ref, 'HEAD']).trim()
  const worse = []
  for (const { file, from } of changedSince(repoDir, base)) {
    const now = commentCountOf(file, repoDir)
    if (!now) continue
    const existed = existsAt(repoDir, base, from)
    const allowed = existed && isScannedFile(from) ? countCommentLines(showAt(repoDir, base, from), kindOfFile(from)) : 0
    if (now > allowed) worse.push({ file, now, allowed, isNew: !existed })
  }
  return { base, worse }
}

const LISTED_LINES = 20

export function addedLineNumbers(repoDir, ref, file, from = file) {
  const diff = gitAt(repoDir, ['-c', 'core.quotepath=off', 'diff', '-M', '--no-color', '--no-ext-diff', '-U0', ref, '--', ...new Set([from, file])])
  const added = new Set()
  for (const [, start, count = '1'] of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    for (let i = 0; i < Number(count); i++) added.add(Number(start) + i)
  }
  return added
}

const newCommentRows = (rows, { file, isNew }, repoDir, ref, renames) => {
  const from = renames.get(file)
  if (isNew && !from) return { label: '這次新增', rows }
  if (ref) {
    const added = addedLineNumbers(repoDir, ref, file, from)
    const mine = rows.filter(r => added.has(r.line))
    if (mine.length) return { label: '這次新增', rows: mine }
  }
  return { label: '比不出新增的是哪幾行，列出全部', rows }
}

export function explainWorse(worse, repoDir = repoRoot, ref = worse.length ? resolveBaseRef(repoDir).ref : undefined) {
  const renames = ref ? renamedSince(repoDir, ref) : new Map()
  return worse.map(entry => {
    const { file, now, allowed, isNew } = entry
    const text = readText(repoDir, file)
    const all = text === null ? [] : commentLines(text, kindOfFile(file))
    const { label, rows } = newCommentRows(all, entry, repoDir, ref, renames)
    const listed = rows.slice(0, LISTED_LINES).map(r => `    第 ${r.line} 行：${r.text.slice(0, 60)}`)
    if (rows.length > LISTED_LINES) listed.push(`    …共 ${rows.length} 行`)
    return [`${file}：現在 ${now} 行有註釋，改之前 ${allowed} 行${isNew ? '（新檔案）' : ''}；${label}：`, ...listed].join('\n')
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
    const unknown = args.filter(a => a.startsWith('-'))
    if (unknown.length) { console.error(`不認得的參數：${unknown.join(' ')}。#4157 起不存基準檔，不用更新；要看某個檔的註釋行用 --lines 路徑`); process.exit(2) }
    const cur = scanComments(repoRoot)
    const total = Object.values(cur).reduce((a, b) => a + b, 0)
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
