import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripSlashComments, stripSqlComments } from '../helpers/name-key-strip.mjs'
import { acctErrorText as acctBackend } from '../../../supabase/functions/_shared/account_switch.ts'
import { groupErrorText as groupBackend } from '../../../supabase/functions/_shared/groups.ts'
import { launchErrorText as launchBackend } from '../../../supabase/functions/_shared/launch.ts'
import { partnerOpErrorText as partnerBackend } from '../../../supabase/functions/_shared/partner_ops.ts'
import { secretErrorText as secretBackend } from '../../../supabase/functions/_shared/secret_remote.ts'
import { fail as termFail } from '../../../supabase/functions/_shared/term_request.ts'
import { acctErrorText } from '../../ui/lib/account/acct-error.mjs'
import { switchFailReason } from '../../ui/lib/account/switch-result.mjs'
import { launchErrorText } from '../../ui/lib/mobile/mobile-launch.mjs'
import { pasteErrorText } from '../../ui/lib/notice/login-code-ask.mjs'
import { errorText as secretErrorText } from '../../ui/lib/notice/secret-ask.mjs'
import { opErrorText } from '../../ui/lib/partner/partner-ops.mjs'
import { groupErrorText } from '../../ui/lib/rooms/groups.mjs'
import { errorText as termErrorText } from '../../ui/lib/term/term-ask.mjs'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const DOC = 'docs/後台錯誤代碼.md'
const FUNCTIONS = 'supabase/functions/', MIGRATIONS = 'supabase/migrations/'
const NONE = '—'
const HEADS = {
  domains: ['領域', '後台檔', '動作', '畫面的對照', '現在怎麼顯示', '在哪看得到', '第一批', '歸哪張單'],
  silent: ['後台檔', '動作或用途', '誰讀', '為什麼不進字串表'],
  tables: ['後台檔', '表', '領域', '代碼'],
  others: ['後台檔', '表', '內容', '要不要翻'],
  codes: ['後台檔', '領域', '程式寫的代碼', '資料庫函式可能回的代碼'],
  loose: ['後台檔', '白話', '同一份回應的代碼', '要注意'],
  compare: ['領域', '畫面的函式', '逐字相同', '只差句尾句號', '句子不同', '畫面沒有自己的句子'],
}
const CJK = /[一-鿿]/
const CODE = '[a-z][a-z0-9]*(?:_[a-z0-9]+)*'
const uniq = list => [...new Set(list)].sort()
const read = rel => fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')

const backendSources = () => fs.readdirSync(path.join(REPO, FUNCTIONS), { recursive: true }).map(f => String(f).split(path.sep).join('/'))
  .filter(f => f.endsWith('.ts') && !/_(?:test|testkit)\.ts$/.test(f)).sort().map(file => ({ file, text: stripSlashComments(read(FUNCTIONS + file)) }))
const migrations = () => fs.readdirSync(path.join(REPO, MIGRATIONS)).filter(f => f.endsWith('.sql')).sort().map(file => ({ file, text: read(MIGRATIONS + file) }))

function endOf(text, at, stops) {
  let i = at
  for (; i < text.length && !stops.includes(text[i]); i++) {
    const c = text[i]
    if ('"\'`'.includes(c)) for (i++; i < text.length && text[i] !== c; i++) { if (text[i] === '\\') i++ }
    else if ('{[('.includes(c)) i = endOf(text, i + 1, '}])')
  }
  return i
}
function splitTop(text) {
  const out = []
  for (let i = 0; i <= text.length;) { const end = endOf(text, i, ','); out.push(text.slice(i, end).trim()); i = end + 1 }
  return out.filter(Boolean)
}
const entriesOf = body => splitTop(body).map(s => /^(?:"([^"]+)"|([\p{L}_$][\p{L}\p{N}_$]*))\s*:\s*([\s\S]*)$/u.exec(s)).filter(Boolean).map(m => ({ key: m[1] ?? m[2], value: m[3] }))

function tablesIn({ file, text }) {
  const out = []
  for (const m of text.matchAll(/\b(?:const|let|var)\s+(\w+)\s*(?::[^=]*)?=\s*(?:Object\.freeze\()?\{/g)) {
    const from = m.index + m[0].length, to = endOf(text, from, '}')
    const entries = entriesOf(text.slice(from, to))
    const oneReply = entries.some(e => ['message', 'detail'].includes(e.key) && /^["`]/.test(e.value))
    if (!oneReply && entries.some(e => CJK.test(e.value))) out.push({ file, table: m[1], keys: entries.map(e => e.key), from, to })
  }
  return out
}

function scatteredIn(source) {
  const tables = tablesIn(source)
  const re = new RegExp(`(?:case\\s+"${CODE}"\\s*:\\s*return\\s+|\\[\\s*"${CODE}"\\s*,\\s*|"?\\b${CODE}"?\\s*===?\\s*"${CODE}"\\s*\\?\\s*)["\`][^"\`\\n]*[一-鿿][^"\`\\n]*["\`]`, 'g')
  return [...source.text.matchAll(re)].filter(m => !tables.some(t => m.index >= t.from && m.index < t.to)).map(m => m[0])
}

function looseIn(source, textConsts) {
  const tables = tablesIn(source)
  const outside = m => !tables.some(t => m.index >= t.from && m.index < t.to)
  const sentences = expr => [
    ...[...expr.matchAll(/"([^"\n]*[一-鿿][^"\n]*)"|`([^`]*[一-鿿][^`]*)`/g)].map(m => m[1] ?? m[2].replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, '…')),
    ...[...expr.matchAll(/\b[A-Z][A-Z0-9_]+\b/g)].map(m => textConsts[m[0]]).filter(Boolean),
  ]
  const out = []
  for (const m of source.text.matchAll(/\b(?:detail|message)\s*:\s*/g)) if (outside(m)) { const at = m.index + m[0].length; out.push(...sentences(source.text.slice(at, endOf(source.text, at, ',;})')))) }
  for (const m of source.text.matchAll(/\?\?\s*(["`][^"`\n]*["`])/g)) if (outside(m)) out.push(...sentences(m[1]))
  return uniq(out)
}

const HELPER = /\b(?:const|function)\s+(\w+)\s*(?:=\s*)?(?:\(\w+: string\) => )?\((?:(status): number, )?(?:code|error): string[,)]/g
const ownHelpers = text => new Map([...text.matchAll(HELPER)].map(m => [m[1], m[2] ? 1 : 0]))
function helpersOf(source, byFile) {
  const out = ownHelpers(source.text)
  for (const m of source.text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
    const from = byFile.get(path.posix.join(path.posix.dirname(source.file), m[2]))
    if (!from) continue
    const theirs = ownHelpers(from.text)
    for (const part of m[1].split(',')) {
      const [name, alias] = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)
      if (theirs.has(name) && !out.has(alias ?? name)) out.set(alias ?? name, theirs.get(name))
    }
  }
  return out
}

function literalCodes(expr, consts) {
  const picks = expr.replace(/[=!]==?\s*"[^"]*"/g, '')
  return [
    ...[...picks.matchAll(new RegExp(`"(${CODE})"`, 'g'))].map(m => m[1]),
    ...[...picks.matchAll(/\b[A-Z][A-Z0-9_]+\b/g)].map(m => consts[m[0]]).filter(Boolean),
  ]
}
function returnedBy(text, ident, consts) {
  const callee = new RegExp(`\\bconst ${ident} = (?:await )?(\\w+)\\(`).exec(text)?.[1]
  const at = callee ? text.search(new RegExp(`\\bfunction ${callee}\\(`)) : -1
  if (at < 0) return []
  const from = text.indexOf('{\n', at)
  return [...text.slice(from + 1, endOf(text, from + 1, '}')).matchAll(/\breturn\s+("[^"]*")/g)].flatMap(m => literalCodes(m[1], consts))
}
function codesIn(source, consts, helpers) {
  const { text } = source, out = []
  for (const m of text.matchAll(/(?<![.\w])error:\s*/g)) { const at = m.index + m[0].length; out.push(...literalCodes(text.slice(at, endOf(text, at, ',;})')), consts)) }
  if (/\{ error,/.test(text)) for (const m of text.matchAll(/\bconst error = ([^;]+);/g)) out.push(...literalCodes(m[1], consts))
  for (const m of text.matchAll(/(?<![.\w])(\w+)(?:\([^()]*\))?\(/g)) {
    if (!helpers.has(m[1]) || /function\s+$/.test(text.slice(Math.max(0, m.index - 12), m.index))) continue
    const at = m.index + m[0].length
    const arg = splitTop(text.slice(at, endOf(text, at, ')')))[helpers.get(m[1])] ?? ''
    out.push(...literalCodes(arg, consts), ...(/^\w+$/.test(arg) ? returnedBy(text, arg, consts) : []))
  }
  return uniq(out)
}

function sqlFunctions(files) {
  const defs = new Map()
  for (const { file, text } of files) {
    if (file.endsWith('_asn_relay_rename.sql')) continue
    const sql = stripSqlComments(text).replaceAll('irori_relay_', 'asn_relay_')
    for (const m of sql.matchAll(/\bcreate\s+(?:or\s+replace\s+)?function\s+(?:\w+\.)?(\w+)\s*\(|\balter\s+function\s+(?:\w+\.)?(\w+)\s*\([^)]*\)\s*rename\s+to\s+(\w+)/gi)) {
      if (m[2]) { if (defs.has(m[2])) defs.set(m[3], defs.get(m[2])); continue }
      const tag = /\bas\s+(\$\w*\$)/i.exec(sql.slice(m.index))
      const from = m.index + tag.index + tag[0].length
      defs.set(m[1], sql.slice(from, sql.indexOf(tag[1], from)))
    }
  }
  return defs
}
function sqlCodes(defs, names) {
  const seen = new Set(), out = []
  const walk = name => {
    if (seen.has(name) || !defs.has(name)) return
    seen.add(name)
    out.push(...[...defs.get(name).matchAll(/'error'\s*,\s*'([a-z0-9_]+)'|"error"\s*:\s*"([a-z0-9_]+)"/g)].map(m => m[1] ?? m[2]))
    for (const m of defs.get(name).matchAll(/\b(?:relay|public)\.(\w+)\s*\(/g)) walk(m[1])
  }
  names.forEach(walk)
  return uniq(out)
}
const RPC_CALL = '_shared/rpc_call.ts'
const rpcFailCodes = text => [...text.matchAll(new RegExp(`\\bfail\\("(${CODE})"\\)`, 'g'))].map(m => m[1])
const rpcNames = text => uniq([...text.matchAll(/"(asn_\w+)"/g)].map(m => m[1]))

function scan(sources, sql) {
  const byFile = new Map(sources.map(s => [s.file, s])), defs = sqlFunctions(sql), consts = {}, textConsts = {}
  for (const s of sources) {
    for (const m of s.text.matchAll(new RegExp(`\\bconst ([A-Z][A-Z0-9_]+) = "(${CODE})"`, 'g'))) consts[m[1]] = m[2]
    for (const m of s.text.matchAll(/\bconst ([A-Z][A-Z0-9_]+) = "([^"\n]*[一-鿿][^"\n]*)"/g)) textConsts[m[1]] = m[2]
  }
  const viaRpc = rpcFailCodes(byFile.get(RPC_CALL)?.text ?? '')
  return sources.map(s => ({
    file: s.file,
    tables: tablesIn(s).map(({ table, keys }) => ({ table, keys: uniq(keys) })),
    scattered: scatteredIn(s),
    loose: looseIn(s, textConsts),
    codes: uniq([...codesIn(s, consts, helpersOf(s, byFile)), ...(s.file !== RPC_CALL && /\brpcCall\(/.test(s.text) ? viaRpc : [])]),
    sql: sqlCodes(defs, rpcNames(s.text)),
    lostSql: rpcNames(s.text).filter(n => n.startsWith('asn_relay_') && !defs.has(n)),
  }))
}

const relay = (action, code) => `${action} HTTP 400 ${code}`
const COMPARES = [
  { domain: 'group', name: 'groupErrorText', file: '_shared/groups.ts', table: 'ERROR_TEXT', backend: groupBackend, screen: c => groupErrorText(relay('group', c)) },
  { domain: 'partner', name: 'opErrorText', file: '_shared/partner_ops.ts', table: 'ERROR_TEXT', backend: partnerBackend, screen: c => opErrorText(relay('partner_op', c)) },
  { domain: 'acct', name: 'acctErrorText', file: '_shared/account_switch.ts', table: 'ERROR_TEXT', backend: acctBackend, screen: c => acctErrorText(relay('acct_list', c)) },
  { domain: 'acct', name: 'switchFailReason', file: '_shared/account_switch.ts', table: 'ERROR_TEXT', backend: acctBackend, screen: c => switchFailReason({ error: relay('acct_switch', c) }) },
  { domain: 'launch', name: 'launchErrorText', file: '_shared/launch.ts', table: 'ERROR_TEXT', backend: launchBackend, screen: c => launchErrorText(relay('launch', c)) },
  { domain: 'secret', name: 'secretErrorText', file: '_shared/secret_remote.ts', table: 'ERROR_TEXT', backend: secretBackend, screen: c => secretErrorText(relay('secret_reply', c)) },
  { domain: 'term', name: 'termErrorText', file: '_shared/term_request.ts', table: 'ERROR_TEXT', backend: c => termFail(c).body.detail, screen: c => termErrorText(relay('term_req_decide', c)) },
  { domain: 'logincode', name: 'pasteErrorText', file: '_shared/term_request.ts', table: 'ERROR_TEXT', backend: c => termFail(c).body.detail, screen: c => pasteErrorText(relay('perm_req_reply', c)) },
]
function compareRow({ domain, name, backend, screen }, codes) {
  const same = [], dot = [], differ = [], none = [], generic = screen('zz_unknown')
  for (const c of codes) {
    const a = backend(c), b = screen(c)
    ;(b === generic ? none : a === b ? same : `${a}。` === b ? dot : differ).push(c)
  }
  return [domain, `\`${name}\``, ...[same, dot, differ, none].map(listCell)]
}

const cellsOf = line => { const t = line.trim(); return t.length > 1 && t.startsWith('|') && t.endsWith('|') ? t.slice(1, -1).split('|').map(s => s.trim()) : null }
function tableOf(md, head) {
  const lines = md.split('\n'), at = lines.findIndex(l => cellsOf(l)?.join('|') === head.join('|')), rows = []
  if (at < 0) return rows
  for (let i = at + 2; i < lines.length && cellsOf(lines[i]); i++) rows.push(cellsOf(lines[i]))
  return rows
}
const listCell = codes => (codes.length ? codes.map(c => `\`${c}\``).join(' ') : NONE)
const ticked = cell => [...String(cell ?? '').matchAll(/`([^`]+)`/g)].map(m => m[1])
const splitNames = cell => cell.split('、').filter(n => n !== NONE)
const rowText = cells => `| ${cells.join(' | ')} |`

function check(md, scans, sources) {
  const errs = [], rows = Object.fromEntries(Object.entries(HEADS).map(([k, head]) => [k, tableOf(md, head)]))
  for (const [k, head] of Object.entries(HEADS)) {
    if (!rows[k].length) errs.push(`找不到表頭是「${rowText(head)}」的表，或表是空的`)
    for (const r of rows[k]) if (r.length !== head.length || r.some(c => !c)) errs.push(`這一列要有 ${head.length} 欄而且不能空：${rowText(r)}`)
  }
  const backend = new Set(scans.map(s => s.file)), actions = sources.map(s => s.text).join('\n')
  const domainFiles = new Map(), silentFiles = new Set()
  for (const [domain, file, action, screen, , , first, ticket] of rows.domains) {
    if (!/^[a-z]+$/.test(domain)) errs.push(`領域「${domain}」只能是小寫英文字母`)
    if (domainFiles.has(domain)) errs.push(`領域「${domain}」寫了兩列`)
    const files = ticked(file)
    domainFiles.set(domain, files)
    for (const f of files) if (!backend.has(f)) errs.push(`領域「${domain}」寫的後台檔不存在：${f}`)
    for (const a of ticked(action)) if (!actions.includes(`"${a}"`)) errs.push(`領域「${domain}」寫的動作後台沒有：${a}`)
    const refs = ticked(screen)
    if (!refs.length) errs.push(`領域「${domain}」沒有寫畫面的對照在哪支檔`)
    for (const ref of refs) {
      const [p, name] = ref.split(':')
      if (!name || !fs.existsSync(path.join(REPO, p))) errs.push(`領域「${domain}」寫的對照不存在（要寫成「檔案:名稱」）：${ref}`)
      else if (!new RegExp(`\\b(?:const|fn|function)\\s+${name}\\b`).test(read(p))) errs.push(`領域「${domain}」寫的 ${p} 裡沒有 ${name}`)
    }
    if (!['做', '不做'].includes(first)) errs.push(`領域「${domain}」的「第一批」只能寫「做」或「不做」`)
    if (!/#\d+/.test(ticket)) errs.push(`領域「${domain}」沒有寫歸哪張單`)
  }
  for (const [file] of rows.silent) for (const f of ticked(file)) { silentFiles.add(f); if (!backend.has(f)) errs.push(`不進字串表那張表寫的後台檔不存在：${f}`) }

  const same = (kind, want, got) => {
    const have = new Set(got.map(rowText)), need = new Set(want.map(rowText))
    for (const r of need) if (!have.has(r)) errs.push(`${kind}，清單要有這一列：${r}`)
    for (const r of have) if (!need.has(r)) errs.push(`${kind}，清單這一列跟後台對不上：${r}`)
  }
  const domainOf = file => { const l = [...domainFiles].filter(([, files]) => files.includes(file)).map(([d]) => d); return l.length ? l.join('、') : NONE }
  const coded = scans.filter(s => s.codes.length || s.sql.length)
  same('後台檔回的代碼', coded.map(s => [`\`${s.file}\``, domainOf(s.file), listCell(s.codes), listCell(s.sql)]), rows.codes)
  for (const s of coded) if (domainOf(s.file) === NONE && !silentFiles.has(s.file)) errs.push(`${s.file} 會回代碼，要在領域表或「不進字串表」那張表登記`)

  const all = scans.flatMap(s => s.tables.map(t => ({ file: s.file, ...t })))
  const isOther = t => rows.others.some(r => ticked(r[0])[0] === t.file && ticked(r[1])[0] === t.table)
  for (const [file, table] of rows.others) if (!all.some(t => t.file === ticked(file)[0] && t.table === ticked(table)[0])) errs.push(`不是錯誤代碼的那張表寫的對照表不存在：${file} ${table}`)
  same('後台的對照表', all.filter(t => !isOther(t)).map(t => [`\`${t.file}\``, `\`${t.table}\``, listCell(t.keys)]), rows.tables.map(([f, n, , c]) => [f, n, c]))
  for (const [file, name, domains] of rows.tables) for (const d of splitNames(domains)) if (!domainFiles.get(d)?.includes(ticked(file)[0])) errs.push(`對照表 ${file} ${name} 寫的領域「${d}」，領域表沒有把這支檔登記在它底下`)
  same('沒進對照表的白話', scans.flatMap(s => s.loose.map(t => [`\`${s.file}\``, t])), rows.loose.map(r => r.slice(0, 2)))
  for (const s of scans) for (const t of s.scattered) errs.push(`${s.file} 把代碼和白話寫在對照表以外的地方，請收進對照表：${t}`)
  for (const s of scans) for (const n of s.lostSql) errs.push(`${s.file} 呼叫的 ${n} 在資料庫異動檔裡找不到，讀不到它會回哪些代碼`)

  same('後台與畫面的句子比對', COMPARES.map(c => compareRow(c, all.find(t => t.file === c.file && t.table === c.table)?.keys ?? [])), rows.compare)
  return errs
}

const SOURCES = backendSources(), SQL = migrations(), MD = read(DOC)
const SCANS = scan(SOURCES, SQL)
const run = ({ sources = SOURCES, sql = SQL, md = MD } = {}) => check(md, sources === SOURCES && sql === SQL ? SCANS : scan(sources, sql), sources)
const appended = (file, text) => { assert.ok(SOURCES.some(s => s.file === file), file); return SOURCES.map(s => (s.file === file ? { ...s, text: `${s.text}\n${text}\n` } : s)) }
const added = (file, text) => [...SOURCES, { file, text }]
const reports = (errs, ...words) => assert.ok(errs.some(e => words.every(w => e.includes(w))), `應該要報 ${words.join('、')}，實際：\n${errs.join('\n')}`)

test('#6623 後台錯誤代碼清單跟後台、畫面現在的程式一致', () => {
  const errs = run()
  assert.equal(errs.length, 0, `\n${errs.join('\n')}`)
})

test('#6623 後台新增一張對照表，清單沒有就紅', () => {
  reports(run({ sources: added('_shared/zz_new.ts', 'const ZZ_TEXT: Record<string, string> = {\n  zz_gone: "已經不在了",\n};') }), '_shared/zz_new.ts', 'ZZ_TEXT', 'zz_gone')
  reports(run({ sources: appended('_shared/usage.ts', 'const ZZ_ERRORS = { zz_gone: { status: 404, message: "已經不在了" } };') }), '_shared/usage.ts', 'ZZ_ERRORS', 'zz_gone')
})

test('#6623 既有的每張對照表多一個代碼，清單沒有就紅', () => {
  const rows = tableOf(MD, HEADS.tables).map(([file, name]) => [ticked(file)[0], ticked(name)[0]])
  assert.ok(rows.length > 0)
  for (const [file, name] of rows) {
    const sources = SOURCES.map(s => (s.file === file ? { ...s, text: s.text.replace(new RegExp(`(const ${name}\\b[^=]*= \\{)`), '$1\n  zz_full: "滿了",') } : s))
    reports(run({ sources }), file, name, 'zz_full')
  }
})

test('#6623 後台程式多回一個代碼，清單沒有就紅：直接寫、經過回錯誤的小函式、從檢查函式回來', () => {
  reports(run({ sources: appended('relay/index.ts', 'const zz = () => json(400, { error: "zz_ids" });') }), 'relay/index.ts', 'zz_ids')
  reports(run({ sources: appended('_shared/attachments.ts', 'const zz = () => err(400, "zz_metadata");') }), '_shared/attachments.ts', 'zz_metadata')
  reports(run({ sources: appended('_shared/groups.ts', 'function zzCheck(v: string) {\n  return "zz_perm";\n}\nconst zz = () => {\n  const zzErr = zzCheck("x");\n  return groupFail(zzErr);\n};') }), '_shared/groups.ts', 'zz_perm')
  reports(run({ sources: appended('_shared/perm_request.ts', 'const zz = () => fail("zz_cipher");') }), '_shared/perm_request.ts', 'zz_cipher')
  reports(run({ sources: added('_shared/zz_new.ts', 'export const go = () => ({ status: 400, body: { error: "zz_new" } });') }), '_shared/zz_new.ts', 'zz_new')
  reports(run({ sources: added('_shared/zz_new.ts', 'export const go = () => ({ status: 400, body: { error: "zz_new" } });') }), '_shared/zz_new.ts', '登記')
})

test('#6623 經過 rpcCall 呼叫資料庫的檔都算會回 rpcCall 自己回的代碼，清單沒有就紅', () => {
  const users = SOURCES.filter(s => /\brpcCall\(/.test(s.text)).map(s => s.file)
  assert.ok(users.includes('_shared/term_request.ts') && users.includes('_shared/perm_request.ts'), users.join('、'))
  for (const file of users) assert.ok(SCANS.find(s => s.file === file).codes.includes('internal'), file)
  reports(run({ sources: appended('_shared/rpc_call.ts', 'const zz = (fail: (code: string) => unknown) => fail("zz_rpc");') }), '_shared/term_request.ts', 'zz_rpc')
})

test('#6623 資料庫函式多回一個代碼，清單沒有就紅；註解裡的不算', () => {
  const file = '29990101000000_zz.sql'
  const body = "create or replace function public.asn_relay_leave(p_node text) returns jsonb language plpgsql as $function$\nbegin\n  return jsonb_build_object('error', 'zz_sql');\nend;\n$function$;\n"
  reports(run({ sql: [...SQL, { file, text: body }] }), 'relay/index.ts', 'zz_sql')
  assert.ok(!run({ sql: [...SQL, { file, text: body.replaceAll(/^/gm, '-- ') }] }).some(e => e.includes('zz_sql')))
})

test('#6623 白話沒進對照表、或寫成散開的對照，清單沒有就紅', () => {
  reports(run({ sources: appended('_shared/usage.ts', 'export const zz = () => ({ status: 400, body: { message: "只有中文" } });') }), '_shared/usage.ts', '只有中文')
  reports(run({ sources: added('_shared/zz_new.ts', 'export const zz = (c: string) => {\n  switch (c) {\n    case "zz_gone": return "已經不在了";\n  }\n};') }), '_shared/zz_new.ts', 'zz_gone')
  reports(run({ sources: added('_shared/zz_new.ts', 'export const zz = new Map([["zz_gone", "已經不在了"]]);') }), '_shared/zz_new.ts', 'zz_gone')
})

test('#6623 清單少一列、寫了不存在的檔或名稱、句子比對過期，都會紅', () => {
  const without = start => MD.split('\n').filter(l => !l.startsWith(start)).join('\n')
  for (const s of SCANS) {
    for (const t of s.tables) reports(run({ md: without(`| \`${s.file}\` | \`${t.table}\` |`) }), s.file, t.table)
    if (s.codes.length || s.sql.length) reports(run({ md: without(`| \`${s.file}\` | `) }), '後台檔回的代碼', s.file)
  }
  reports(run({ md: MD.replace(/`(app\/[^`:]+):\w+`/, '`$1:zzErrorText`') }), 'zzErrorText')
  reports(run({ md: MD.replace(/`(app\/)([^`:]+):/, '`$1zz/$2:') }), '對照不存在')
  for (const c of COMPARES) reports(run({ md: without(`| ${c.domain} | \`${c.name}\` |`) }), '後台與畫面的句子比對', c.name)
})
