// 名字當鍵守門（#2479）的掃描：哪些檔要掃、算哪一區、套哪些規則。一次掃 Rust、JS、TS、SQL、Kotlin。
// Rust 正式碼用 hint-registry-scan.mjs 的 rustProd；被它挖掉的測試模組與測試檔另外掃，算在 tests 區。
import fs from 'node:fs'
import path from 'node:path'
import { gitAt } from './pr-base.mjs'
import { rustProd, rustNoComments, isRustTestFile } from './hint-registry-scan.mjs'
import { stripSlashComments, stripSqlComments, stripHtmlComments } from './name-key-strip.mjs'
import { RULES, findEntryCalls, sqlFunctionRanges } from './name-key-rules.mjs'

export const BLOCKS = Object.freeze(['core', 'launch', 'ops-cli', 'ui', 'supabase', 'retiring', 'tests'])
export const MIGRATIONS = 'supabase/migrations/'
const ROOTS = ['relay', 'supabase', 'tools', 'site', 'tests', '.github', 'cloudflare', 'archive']
const LANG = Object.freeze({ '.rs': 'rs', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.ts': 'js', '.tsx': 'js', '.html': 'html', '.sql': 'sql', '.kt': 'kt' })
// 守門自己的檔：裡面滿是拿來驗規則的假程式碼
const SELF = /^relay\/asn\/test\/(?:name-key-guard\.test\.mjs|helpers\/name-key-[\w-]+\.mjs)$/
// supabase/sql 是舊後台已套用的編號 SQL 與回復檔：歷史，不掃（回復檔本來就是把舊定義放回去）
const SKIP = /(?:^|\/)(?:vendor|node_modules)\/|\.min\.js$|^supabase\/sql\//

const RETIRING = ['relay/machine/', 'relay/cloud-agent/', 'supabase/functions/irori-relay/', 'archive/relay-channel/']
const SRC = 'relay/asn/src-tauri/src/'
const OPS_CLI = [`${SRC}cli/`, `${SRC}bridge/partner_ops`, `${SRC}bridge/engines/`, `${SRC}self_windows`, 'relay/pi-extension/', 'relay/claude-mod/', 'relay/shared/', 'tools/', '.github/', 'cloudflare/']
const UI = ['relay/asn/ui/', 'relay/asn/src-tauri/gen/android/', 'site/']

export const isTestPath = f => /(?:^|\/)(?:test|tests|__tests__)\/|\.test\.|\.spec\.|_test\.|^relay\/asn\/scripts\//.test(f) ||
  (f.endsWith('.rs') && (isRustTestFile(path.posix.basename(f)) || path.posix.basename(f).startsWith('test_')))

export function blockOf(f) {
  if (isTestPath(f)) return 'tests'
  const under = list => list.some(p => f.startsWith(p))
  if (under(RETIRING)) return 'retiring'
  if (f.startsWith('supabase/')) return 'supabase'
  if (f.startsWith(`${SRC}launch/`)) return 'launch'
  if (under(OPS_CLI)) return 'ops-cli'
  if (under(UI)) return 'ui'
  return 'core'
}

export const langOf = f => LANG[path.posix.extname(f)]
/** 要不要掃：副檔名認得、不是守門自己或第三方檔；SQL 只掃版本號（檔名前 14 碼）大於切點的 migration */
export function isScanned(f, cutoff) {
  const lang = langOf(f)
  // 退場資料夾整個不掃（領隊 11-30：馬上要刪，不建基準）；退場區塊保留空基準，刪除那張一起拿掉
  if (!lang || SKIP.test(f) || SELF.test(f) || RETIRING.some(p => f.startsWith(p))) return false
  if (lang === 'sql') return f.startsWith(MIGRATIONS) && path.posix.basename(f).slice(0, 14) > cutoff
  return true
}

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

/**
 * 掃一批來源 [{ file: 從 repo 根算的路徑, text }]。entries 是入口名單資料檔。
 * 回傳 { files: 各語言掃了幾個檔, hits: [{ rule, block, file, line, text }], calls: [{ fn, file, line, text }] }
 * 入口檔（資料檔列的）准比名字：R1～R7 與呼叫登記都不算它；SQL 入口函式本體裡的 R7 放行。
 */
export function scanSources(sources, entries) {
  const entryFiles = new Set([...(entries.rust?.files ?? []), ...(entries.js?.files ?? [])])
  const files = {}
  const hits = []
  const calls = []
  for (const { file, text } of sources) {
    if (!isScanned(file, entries.migrationCutoff) || entryFiles.has(file)) continue
    const lang = langOf(file)
    files[lang] = (files[lang] ?? 0) + 1
    for (const { block, code } of sourcesOf(file, text)) {
      const where = lineFinder(code)
      const allowed = lang === 'sql' ? sqlFunctionRanges(code, entries.sql?.functions ?? []) : []
      for (const rule of RULES) {
        const find = rule.find[lang]
        if (!find || (rule.applies && !rule.applies(file, lang))) continue
        for (const index of find(code)) {
          if (rule.id === 'R7' && allowed.some(([a, b]) => index >= a && index < b)) continue
          hits.push({ rule: rule.id, block, file, ...where(index) })
        }
      }
      for (const { fn, index } of findEntryCalls(code, lang, entries.js?.functions)) calls.push({ fn, file, ...where(index) })
    }
  }
  return { files, hits, calls }
}

/** 工作樹裡要掃的檔：版控內的加上還沒加進版控、但沒被忽略的新檔 */
export function readRepo(repoDir, entries) {
  const listed = gitAt(repoDir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...ROOTS]).split('\0')
  return [...new Set(listed)].filter(f => f && isScanned(f, entries.migrationCutoff)).sort().flatMap(file => {
    try { return [{ file, text: fs.readFileSync(path.join(repoDir, file), 'utf8') }] }
    catch (e) { if (e.code === 'ENOENT') return []; throw e }   // 版控裡還列著、工作樹已刪掉的檔
  })
}
