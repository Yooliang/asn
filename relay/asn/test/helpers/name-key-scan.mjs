// 名字當鍵守門（#2479）的掃描：哪些檔要掃、算哪一區、套哪些規則。一次掃 Rust、JS、TS、SQL、Kotlin。
// Rust 正式碼用 hint-registry-scan.mjs 的 rustProd；被它挖掉的測試模組與測試檔另外掃，算在 tests 區。
import fs from 'node:fs'
import path from 'node:path'
import { gitAt } from './pr-base.mjs'
import { rustProd, rustNoComments, isRustTestFile } from './hint-registry-scan.mjs'
import { stripSlashComments, stripSqlComments, stripHtmlComments } from './name-key-strip.mjs'
import { RULES, findEntryCalls } from './name-key-rules.mjs'
import { sqlFunctionRanges } from './name-key-sql.mjs'

export const BLOCKS = Object.freeze(['core', 'launch', 'ops-cli', 'ui', 'supabase', 'tests'])
export const MIGRATIONS = 'supabase/migrations/'
const ROOTS = ['relay', 'supabase', 'tools', 'site', 'tests', '.github', 'cloudflare', 'archive', 'release', 'build', 'ci', 'plugins', 'deploy', 'shared']   // 4b：腳本搬出 relay/asn/scripts、tools、.github/scripts 後的新頂層資料夾（舊的保留）；4c：relay/shared 搬到 shared、claude-mod 與 pi-extension 搬進 plugins
const LANG = Object.freeze({ '.rs': 'rs', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.ts': 'js', '.tsx': 'js', '.html': 'html', '.sql': 'sql', '.kt': 'kt' })
// 守門自己的檔：裡面滿是拿來驗規則的假程式碼。逐一列名，新增守門檔要加在這裡
const SELF_HELPERS = ['base', 'calls', 'compare', 'entries', 'moves', 'parens', 'r2', 'redefine', 'rules', 'scan', 'sql', 'strip', 'words']
const SELF = new Set([
  'relay/asn/test/ui/name-key-guard.test.mjs',
  'relay/asn/test/rust/name-key-base.test.mjs',
  ...SELF_HELPERS.map(n => `relay/asn/test/helpers/name-key-${n}.mjs`),
])
// supabase/sql 是舊後台已套用的編號 SQL 與回復檔：歷史，不掃（回復檔本來就是把舊定義放回去）
const SKIP = /(?:^|\/)(?:vendor|node_modules)\/|\.min\.js$|^supabase\/(?:sql|rollback)\//

// 封存、只留作歷史參考的資料夾（見 docs/退場清單.md）：不會再改，不掃
const ARCHIVED = ['archive/relay-channel/']
const SRC = 'relay/asn/src-tauri/src/'
const OPS_CLI = [`${SRC}cli/`, `${SRC}bridge/partner_ops`, `${SRC}bridge/engines/`, `${SRC}self_windows`, `${SRC}mailroom/self_windows`, 'relay/pi-extension/', 'relay/claude-mod/', 'relay/shared/', 'plugins/pi/', 'plugins/claude-mod/', 'shared/', 'tools/', '.github/', 'cloudflare/', 'release/']
const UI = ['relay/asn/ui/', 'relay/asn/src-tauri/gen/android/', 'site/']

export const isTestPath = f => /(?:^|\/)(?:test|tests|__tests__)\/|\.test\.|\.spec\.|_test\.|^relay\/asn\/scripts\/|^(?:ci|build|deploy)\/|^plugins\/aegis\//.test(f) ||
  (f.endsWith('.rs') && (isRustTestFile(path.posix.basename(f)) || path.posix.basename(f).startsWith('test_')))

export function blockOf(f) {
  if (isTestPath(f)) return 'tests'
  const under = list => list.some(p => f.startsWith(p))
  if (f.startsWith('supabase/')) return 'supabase'
  if (f.startsWith(`${SRC}launch/`)) return 'launch'
  if (under(OPS_CLI)) return 'ops-cli'
  if (under(UI)) return 'ui'
  return 'core'
}

export const langOf = f => LANG[path.posix.extname(f)]

// 版本號在切點以內、守門上線時進行中的那一支（#2660）：base 上還沒有它時也不掃
export const EXEMPT_OLD_MIGRATION = `${MIGRATIONS}20261130300000_inbox_partner_id.sql`
export const versionOf = f => path.posix.basename(f).slice(0, 14)
// 版本號大於切點的一律掃；切點以內的只要 base 上沒有（新加的檔）也掃。baseMigrations 是 null＝拿不到 base
const isNewMigration = (f, cutoff, baseMigrations) => versionOf(f) > cutoff ||
  Boolean(baseMigrations && !baseMigrations.has(f) && f !== EXEMPT_OLD_MIGRATION)

/** 要不要掃：副檔名認得、不是守門自己或第三方檔；SQL 只掃新的 migration */
export function isScanned(f, cutoff, baseMigrations = null) {
  const lang = langOf(f)
  if (!lang || SKIP.test(f) || SELF.has(f) || ARCHIVED.some(p => f.startsWith(p))) return false
  if (lang === 'sql') return f.startsWith(MIGRATIONS) && isNewMigration(f, cutoff, baseMigrations)
  return true
}

/** 某個提交上的 migration 路徑清單 */
export const migrationsAt = (repoDir, ref) =>
  new Set(gitAt(repoDir, ['ls-tree', '--full-tree', '-r', '-z', '--name-only', ref, '--', MIGRATIONS]).split('\0').filter(Boolean))

/** 一個檔拆成 [{ block, code }]：Rust 正式檔分成正式碼與測試模組兩份，其他整檔一份 */
export function sourcesOf(file, raw) {
  const text = raw.replace(/\r\n/g, '\n')
  const lang = langOf(file)
  const block = blockOf(file)
  if (lang !== 'rs') {
    const strip = { sql: stripSqlComments, html: stripHtmlComments, kt: t => stripSlashComments(t, { regex: false }) }[lang] ?? stripSlashComments
    return [{ block, code: strip(text) }]
  }
  const all = rustNoComments(text)
  if (block === 'tests') return [{ block, code: all }]
  const prod = rustProd(text)
  // 正式碼挖掉的部分＝測試模組：兩份等長，逐字取「正式碼裡被清掉」的字
  let rest = ''
  for (let i = 0; i < all.length; i++) rest += all[i] === prod[i] ? (all[i] === '\n' ? '\n' : ' ') : all[i]
  return [{ block, code: prod }, { block: 'tests', code: rest }]
}

const lineFinder = code => {
  const starts = [0]
  for (let i = code.indexOf('\n'); i >= 0; i = code.indexOf('\n', i + 1)) starts.push(i + 1)
  return index => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= index) lo = mid; else hi = mid - 1 }
    const end = starts[lo + 1] ?? code.length + 1
    return { line: lo + 1, text: code.slice(starts[lo], end - 1).trim() }
  }
}

// 一段程式（一個區塊）裡的規則命中；index 是在這段程式裡的位置
function hitsIn(file, lang, { block, code }, entries) {
  const where = lineFinder(code)
  const allowed = lang === 'sql' ? sqlFunctionRanges(code, entries.sql?.functions ?? []) : []
  const inEntry = (rule, index) => rule === 'R7' && allowed.some(([a, b]) => index >= a && index < b)
  return RULES.filter(r => r.find[lang] && (!r.applies || r.applies(file, lang))).flatMap(rule =>
    rule.find[lang](code, file).filter(index => !inEntry(rule.id, index)).map(index => ({ rule: rule.id, block, file, index, ...where(index) })))
}
function callsIn(file, lang, { block, code }, entries) {
  const where = lineFinder(code)
  return findEntryCalls(code, lang, entries.js?.functions).map(({ fn, index }) => ({ fn, file, block, ...where(index) }))
}

/**
 * 掃一批來源 [{ file: 從 repo 根算的路徑, text }]。entries 是入口名單資料檔；baseMigrations 見 isScanned。
 * 回傳 { files: 各語言掃了幾個檔, hits: [{ rule, block, file, index, line, text }], calls: [{ fn, file, block, line, text }] }
 * 入口檔（資料檔列的）准比名字：R1～R7 與呼叫登記都不算它；SQL 入口函式本體裡的 R7 放行。
 */
export function scanSources(sources, entries, { baseMigrations = null } = {}) {
  const entryFiles = new Set([...(entries.rust?.files ?? []), ...(entries.js?.files ?? [])])
  const files = {}
  const hits = []
  const calls = []
  for (const { file, text } of sources) {
    if (!isScanned(file, entries.migrationCutoff, baseMigrations) || entryFiles.has(file)) continue
    const lang = langOf(file)
    files[lang] = (files[lang] ?? 0) + 1
    for (const part of sourcesOf(file, text)) {
      hits.push(...hitsIn(file, lang, part, entries))
      calls.push(...callsIn(file, lang, part, entries))
    }
  }
  return { files, hits, calls }
}

// 版控內的加上還沒加進版控、但沒被忽略的新檔
const listFiles = (repoDir, roots) => [...new Set(gitAt(repoDir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...roots]).split('\0'))].filter(Boolean).sort()
const readFiles = (repoDir, files) => files.flatMap(file => {
  try { return [{ file, text: fs.readFileSync(path.join(repoDir, file), 'utf8') }] }
  catch (e) { if (e.code === 'ENOENT') return []; throw e }   // 版控裡還列著、工作樹已刪掉的檔
})

/** 工作樹裡要掃的檔 */
export const readRepo = (repoDir, entries, { baseMigrations = null } = {}) =>
  readFiles(repoDir, listFiles(repoDir, ROOTS).filter(f => isScanned(f, entries.migrationCutoff, baseMigrations)))

/** 工作樹裡全部的 migration（重定義清單要拿舊版本比） */
export const readMigrations = repoDir => readFiles(repoDir, listFiles(repoDir, [MIGRATIONS]).filter(f => f.endsWith('.sql')))
