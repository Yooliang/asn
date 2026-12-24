import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'

export const DOC = 'docs/預設關開關.md'
export const REPO = 'Yooliang/asn'
export const HEADER = ['開關', '種類', '沒設時', '在哪裡讀', '負責打開的單', '怎麼退回']
export const SKIP_HEADER = ['名稱', '為什麼不算']
export const LAUNCH = '上線'
export const OPTION = '設定'
const NOT_ISSUE = '不適用：'
const RUST_SRC = 'app/src-tauri/src'
export const RUST_TABLE = `${RUST_SRC}/flags/table.rs`
export const RUST_DOCS = `${RUST_SRC}/settings/docs.rs`

const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'target', 'test', 'tests', 'test-helpers', 'public', 'build-out', '.git'])
const TEST_FILE = /(?:[_.]test\.[a-z]+|(?:^|\/)tests\.rs|_(?:tests?|it)\.rs)$/
const JS = /\.(?:mjs|js|ts)$/

const lineOf = m => (m[1] ?? '').toUpperCase()
const pick = (text, res) => res.flatMap(re => [...text.matchAll(re)].map(lineOf))

const QUOTED_ASN = /["'](ASN_[A-Z0-9_]+)["']/g
const ENV_CONST = /_ENV\b[^=\n]*=\s*["']([A-Z][A-Z0-9_]+)["']/g
const edgeNames = text => pick(text, [/(?:\benv|\bget|\bEnv)\(\s*["']([A-Z][A-Z0-9_]+)["']/g, ENV_CONST, QUOTED_ASN])
const workerNames = text => pick(text, [/\benv\??\.([A-Z][A-Z0-9_]+)\b/g, ENV_CONST, QUOTED_ASN])
const agentNames = text => [
  ...pick(text, [/\b(?:process\.)?env\??\.(ASN_[A-Z0-9_]+)\b/g, /environ(?:\.get\(|\[)\s*["'](ASN_[A-Z0-9_]+)["']/g, QUOTED_ASN, /\$\{?(ASN_[A-Z0-9_]+)/g]),
  ...pick(text, [/\benv\(\s*["']([A-Z][A-Z0-9_]+)["']\s*\)/g]).map(n => `ASN_${n}`),
]
const workflowNames = text => pick(text, [/\bvars\.([A-Z][A-Z0-9_]+)/g])
const constNames = text => pick(text, [
  /^(?:export\s+)?(?:const|let|var)\s+([A-Z][A-Z0-9_]*)\s*(?::\s*boolean\s*)?=\s*false\b/gm,
  /^(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+([A-Z][A-Z0-9_]*)\s*:\s*bool\s*=\s*false\b/gm,
  /^(?:(?:private|internal|public)\s+)?const\s+val\s+([A-Z][A-Z0-9_]*)\s*(?::\s*Boolean\s*)?=\s*false\b/gm,
])

export const SURFACES = [
  { id: '後台環境變數', roots: ['supabase/functions'], file: /\.ts$/, names: edgeNames },
  { id: '前置 Worker', roots: ['cloudflare'], file: JS, names: workerNames },
  { id: '雲端代理', roots: ['plugins'], file: /\.(?:mjs|js|ts|py|sh)$/, names: agentNames },
  { id: '工作流程變數', roots: ['.github/workflows'], file: /\.ya?ml$/, names: workflowNames },
  { id: '寫死的常數', roots: ['app/ui', RUST_SRC, 'app/src-tauri/gen/android/app/src/main', 'supabase/functions', 'cloudflare', 'plugins', 'shared', 'site_webapp', 'site_liff', 'site_demo', 'site_console/collector', 'site_console/cloud', 'release', 'build', 'ci'], file: /\.(?:mjs|js|ts|rs|kt)$/, names: constNames },
]

export function listFiles(dir, base = '') {
  const abs = path.join(dir, base)
  if (!fs.existsSync(abs)) return []
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap(e => {
    const rel = path.posix.join(base, e.name)
    if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : listFiles(dir, rel)
    return e.isFile() ? [rel] : []
  })
}

const DOLLAR_BODY = /\bcreate\s+(?:or\s+replace\s+)?function\s+([\w.]+)\s*\([\s\S]*?\bas\s+(\$\w*\$)[\s\S]*?\2/gi
const DROPPED = /\bdrop\s+function\s+(?:if\s+exists\s+)?([\w.]+)/gi
const noSqlComments = sql => sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')

export function liveSql(files) {
  const live = new Map()
  const loose = []
  for (const { file, text } of [...files].sort((a, b) => (a.file < b.file ? -1 : 1))) {
    const sql = noSqlComments(text)
    const events = [
      ...[...sql.matchAll(DROPPED)].map(m => ({ at: m.index, name: m[1].toLowerCase() })),
      ...[...sql.matchAll(DOLLAR_BODY)].map(m => ({ at: m.index, name: m[1].toLowerCase(), text: m[0] })),
    ].sort((a, b) => a.at - b.at)
    for (const e of events) {
      if (e.text) live.set(e.name, { file, text: e.text })
      else live.delete(e.name)
    }
    loose.push({ file, text: sql.replace(DOLLAR_BODY, ' ') })
  }
  return [...live.values(), ...loose]
}

const FEATURE_KEY = /\w*features\s*->>?\s*'([a-z][a-z0-9_]*)'/g
const featureKeys = text => [...text.matchAll(FEATURE_KEY)].map(m => m[1])
export function tenantFeatures(files) {
  const live = new Set(liveSql(files).flatMap(({ text }) => featureKeys(text)))
  return files.flatMap(({ file, text }) => [...new Set(featureKeys(noSqlComments(text)))].filter(k => live.has(k)).map(name => ({ name, file })))
}

export function confColumns(files) {
  const out = new Map()
  const add = (file, table, body) => {
    for (const m of body.matchAll(/(?:^|[,(]|\bcolumn(?:\s+if\s+not\s+exists)?)\s*"?([a-z_]\w*)"?\s+boolean\b[^,;]*?\bdefault\s+(true|false)\b/gi)) out.set(`${table}.${m[1]}`, { file, on: m[2].toLowerCase() === 'true' })
    for (const m of body.matchAll(/\balter\s+column\s+"?([a-z_]\w*)"?\s+set\s+default\s+(true|false)\b/gi)) out.set(`${table}.${m[1]}`, { file, on: m[2].toLowerCase() === 'true' })
    for (const m of body.matchAll(/\bdrop\s+column\s+(?:if\s+exists\s+)?"?([a-z_]\w*)/gi)) out.delete(`${table}.${m[1]}`)
  }
  for (const { file, text } of [...files].sort((a, b) => (a.file < b.file ? -1 : 1))) {
    for (const m of noSqlComments(text).matchAll(/\b(?:create|alter)\s+table\s+(?:if\s+(?:not\s+)?exists\s+)?relay\.(\w+_conf)\b([^;]*);/gi)) add(file, m[1].toLowerCase(), m[2])
  }
  return [...out].filter(([, v]) => !v.on).map(([name, v]) => ({ name, file: v.file }))
}

const RUST_OFF = /^關|平台關/
export function rustEnvFlags(text) {
  const out = []
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:prod\(|Flag::new\(Kind::Prod,\s*)"([A-Z0-9_]+)",\s*(?:None|old!\("[A-Z0-9_]+"\)),\s*"((?:[^"\\]|\\.)*)"/)
    if (!m) continue
    if (!RUST_OFF.test(m[2]) && !/Typed::Exact1\b/.test(line)) continue
    const readers = [...(line.match(/&\[((?:"[^"]*",?\s*)+)\]/)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map(r => `${RUST_SRC}/${r[1]}`)
    for (const file of [RUST_TABLE, ...readers]) out.push({ name: m[1], file })
  }
  return out
}

export function rustDocFlags(text) {
  const names = new Map([...text.matchAll(/impl Doc for (\w+) \{\s*const NAME: &'static str = "([^"]+)"/g)].map(m => [m[1], m[2]]))
  const out = []
  for (const [, doc, body] of text.matchAll(/pub struct (\w+Doc) \{([\s\S]*?)\n\s*\}\n/g)) {
    const init = text.match(new RegExp(`impl Default for ${doc} \\{[\\s\\S]*?${doc} \\{([\\s\\S]*?)\\}`))?.[1]
    for (const [, field] of body.matchAll(/^\s*pub (\w+): bool,/gm)) {
      const on = init !== undefined && new RegExp(`\\b${field}: true\\b`).test(init)
      if (!on && !field.endsWith('_off')) out.push({ name: `${names.get(doc) ?? doc}.${field}`, file: RUST_DOCS })
    }
  }
  return out
}

export function scanFlags(dir = repoRoot) {
  const found = new Map()
  const add = (surface, name, file) => {
    const hit = found.get(name) ?? { surfaces: new Set(), files: new Set() }
    hit.surfaces.add(surface)
    hit.files.add(file)
    found.set(name, hit)
  }
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n')
  for (const s of SURFACES) {
    for (const file of s.roots.flatMap(r => listFiles(dir, r))) {
      if (!s.file.test(file) || TEST_FILE.test(file)) continue
      for (const name of s.names(read(file))) add(s.id, name, file)
    }
  }
  const sql = listFiles(dir, 'supabase/migrations').filter(f => f.endsWith('.sql')).map(file => ({ file, text: read(file) }))
  for (const { name, file } of tenantFeatures(sql)) add('帳號旗標', name, file)
  for (const { name, file } of confColumns(sql)) add('後台設定表', name, file)
  for (const { name, file } of rustEnvFlags(read(RUST_TABLE))) add('電腦版環境變數', name, file)
  for (const { name, file } of rustDocFlags(read(RUST_DOCS))) add('電腦版設定檔', name, file)
  return found
}

function splitRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(c => c.trim().replaceAll('\\|', '|'))
}

function tablesOf(md, header) {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const rows = []
  let tables = 0
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('|') || splitRow(lines[i]).join('\0') !== header.join('\0')) continue
    tables++
    for (i += 2; i < lines.length && lines[i].startsWith('|'); i++) rows.push({ line: i + 1, cells: splitRow(lines[i]) })
  }
  return { tables, rows }
}

const ticked = cell => [...cell.matchAll(/`([^`]+)`/g)].map(m => m[1])

export function parseRegistry(md) {
  const main = tablesOf(md, HEADER)
  const skip = tablesOf(md, SKIP_HEADER)
  const rows = main.rows.map(({ line, cells }) => ({
    line,
    width: cells.length,
    empty: cells.some(c => c === ''),
    name: ticked(cells[0])[0] ?? '',
    kind: cells[1] ?? '',
    places: ticked(cells[3] ?? ''),
    anchors: [...(cells[3] ?? '').matchAll(/《([^＃》]+)＃([^》]+)》/g)].map(m => ({ file: m[1], text: m[2] })),
    owner: cells[4] ?? '',
    issue: Number((cells[4] ?? '').match(/^#(\d+)(?!\d)/)?.[1] ?? 0),
  }))
  const skipped = skip.rows.flatMap(({ line, cells }) => ticked(cells[0]).map(name => ({ line, name, reason: cells[1] ?? '' })))
  return { tables: main.tables, skipTables: skip.tables, rows, skipped }
}

export function compare(found, registry, read) {
  const problems = []
  if (registry.tables === 0) problems.push(`${DOC} 找不到表頭是「${HEADER.join('｜')}」的表`)
  if (registry.skipTables === 0) problems.push(`${DOC} 找不到表頭是「${SKIP_HEADER.join('｜')}」的表`)
  const seen = new Map()
  for (const { name, line } of [...registry.rows, ...registry.skipped]) {
    if (seen.has(name)) problems.push(`第 ${line} 行 \`${name}\` 和第 ${seen.get(name)} 行重複：一個名字只能寫一次`)
    else seen.set(name, line)
  }
  for (const row of registry.rows) {
    const where = `第 ${row.line} 行 \`${row.name}\``
    if (!row.name) { problems.push(`第 ${row.line} 行的「開關」要用反引號包名字`); continue }
    if (row.width !== HEADER.length || row.empty) problems.push(`${where} 要正好 ${HEADER.length} 欄、不准空格子`)
    if (row.kind === LAUNCH ? !row.issue : row.kind === OPTION ? !(row.owner.startsWith(NOT_ISSUE) && row.owner.length > NOT_ISSUE.length) : true) {
      problems.push(`${where} 的種類只准「${LAUNCH}」（負責打開的單以 #單號 開頭）或「${OPTION}」（負責打開的單寫「${NOT_ISSUE}原因」）`)
    }
    const hit = found.get(row.name)
    if (row.anchors.length) {
      for (const a of row.anchors) if (!read(a.file)?.includes(a.text)) problems.push(`${where} 登記的《${a.file}＃${a.text}》找不到：開關拿掉或改成開了就刪掉這一列，搬家了就改這一格`)
    } else if (!hit) {
      problems.push(`${where} 程式裡已經沒有這個預設關的開關：拿掉了或改成預設開了就刪掉這一列`)
    } else if (!row.places.length) {
      problems.push(`${where} 的「在哪裡讀」要用反引號寫檔案路徑`)
    }
    for (const p of hit && !row.anchors.length ? row.places : []) if (!hit.files.has(p)) problems.push(`${where} 的「在哪裡讀」寫 \`${p}\`，那個檔沒有讀它；實際在 ${[...hit.files].join('、')}`)
  }
  for (const { name, line, reason } of registry.skipped) {
    if (!reason) problems.push(`第 ${line} 行 \`${name}\` 沒寫為什麼不算`)
    if (!found.has(name)) problems.push(`第 ${line} 行 \`${name}\` 程式裡已經沒有，從「不算」那張表拿掉`)
  }
  for (const [name, hit] of found) {
    if (!seen.has(name)) problems.push(`\`${name}\`（${[...hit.surfaces].join('、')}，${[...hit.files].slice(0, 3).join('、')}）沒登記：預設關的開關加進 ${DOC} 的登記表；不是開關就加進「不算」那張表並寫原因`)
  }
  return problems
}

export function checkRegistry(dir = repoRoot) {
  const read = file => { const p = path.join(dir, file); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null }
  return compare(scanFlags(dir), parseRegistry(read(DOC) ?? ''), read)
}

export function judgeOwners(rows, issueOf) {
  const stale = []
  for (const row of rows.filter(r => r.kind === LAUNCH)) {
    const t = issueOf(row.issue)
    if (t === null) stale.push({ row, why: `#${row.issue} 不存在` })
    else if (t.isPull) stale.push({ row, why: `#${row.issue} 是 PR，要寫單號` })
    else if (t.state === 'closed') stale.push({ row, why: `#${row.issue} 已經關了，程式裡的預設還是關`, closed: true })
  }
  return stale
}

export const MARK = '【開關還沒打開】'
export const noteFor = names => `${MARK}這張單已經關了，但登記表寫由它打開的開關，主線的預設還是關：${names.map(n => `\`${n}\``).join('、')}。\n\n擇一處理：把預設改成開（或整個拿掉開關），同一張 PR 刪掉 ${DOC} 那一列；換一張還開著的單負責，改那一列的單號；本來就要靠部署時設定的，把種類改成「${OPTION}」並寫原因。\n\n這則由每天的排程檢查寫，同一張單、同一組開關只寫一次（#6873）。`

export function patrol({ rows, api, say }) {
  const cache = new Map()
  const issueOf = n => {
    if (!cache.has(n)) {
      const t = api(`repos/${REPO}/issues/${n}`)
      cache.set(n, t && { state: t.state, isPull: Boolean(t.pull_request) })
    }
    return cache.get(n)
  }
  const stale = judgeOwners(rows, issueOf)
  const closed = new Map()
  for (const { row, closed: on } of stale) if (on) closed.set(row.issue, [...(closed.get(row.issue) ?? []), row.name])
  for (const [n, names] of say ? closed : []) {
    const body = noteFor(names)
    const old = []
    for (let page = 1; ; page++) {
      const batch = api(`repos/${REPO}/issues/${n}/comments?per_page=100&page=${page}`) ?? []
      old.push(...batch)
      if (batch.length < 100) break
    }
    if (!old.some(c => c.body?.trim() === body)) say(n, body)
  }
  return stale
}

export function report(stale, count) {
  const head = `【預設關開關】查了 ${count} 個要上線的開關，負責打開的單有問題的 ${stale.length} 個。`
  return [head, ...stale.map(s => `- \`${s.row.name}\`：${s.why}（${DOC} 第 ${s.row.line} 行）`)].join('\n')
}

const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 1 << 26, stdio: ['pipe', 'pipe', 'pipe'] })
const ghGet = url => {
  try {
    return JSON.parse(gh(['api', url]))
  } catch (e) {
    if (/HTTP 404|HTTP 410/.test(String(e.stderr))) return null
    throw e
  }
}
const ghSay = (n, body) => gh(['api', `repos/${REPO}/issues/${n}/comments`, '-F', 'body=@-'], body)

export function main(args, { api = ghGet, say = ghSay, dir = repoRoot, log = console.log } = {}) {
  if (!args.includes('--issues')) {
    const problems = checkRegistry(dir)
    log(problems.length ? problems.map(p => `- ${p}`).join('\n') : `【預設關開關】登記表和程式一致。沒查單號狀態（要連網，加 --issues 才查）。`)
    return problems.length ? 1 : 0
  }
  const { rows } = parseRegistry(fs.readFileSync(path.join(dir, DOC), 'utf8'))
  const launch = rows.filter(r => r.kind === LAUNCH)
  try {
    const stale = patrol({ rows, api, say: args.includes('--comment') ? say : null })
    log(report(stale, launch.length))
    return stale.length ? 1 : 0
  } catch (e) {
    log(`【預設關開關】連不上 GitHub，這次沒查到單號狀態：${String(e.stderr || e.message).trim().slice(0, 200)}`)
    return 3
  }
}

if (isMainScript(import.meta.url)) process.exitCode = main(process.argv.slice(2))
