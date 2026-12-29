import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const DOC = path.join(ROOT, 'docs/預設關開關.md')
const CODE_DIRS = ['cloudflare', 'supabase/functions']
const MIGRATIONS = path.join(ROOT, 'supabase/migrations')

const ENV_READS = [
  /Deno\.env\.get\(\s*["'`]([A-Za-z][A-Za-z0-9_]*)["'`]\s*\)/g,
  /\benv\??\.([A-Z][A-Z0-9_]+)\b/g,
  /\benv\??\.?\[\s*["'`]([A-Z][A-Z0-9_]+)["'`]\s*\]/g,
  /\b(?:get|env|read)\(\s*["'`]([A-Z][A-Z0-9_]+)["'`]\s*\)/g,
  /\b[A-Z0-9_]+_ENV\s*(?::\s*string\s*)?=\s*["'`]([A-Z][A-Z0-9_]+)["'`]/g,
]
const ENV_DESTRUCTURE = /\{([^{}]*)\}\s*=\s*(?:Deno\.)?env\b/g
const WHOLE_ENV = /Deno\.env\.toObject\(|Object\.(?:keys|entries|values)\(\s*env\s*\)/
const FEATURE_READS = /features\s*->>?\s*'([a-z][a-z0-9_]*)'/g

const isCode = f => /\.(?:m?js|ts)$/.test(f) && !/_test\.ts$|\.test\.m?js$|testkit/.test(f)
const codeFiles = dir => fs.readdirSync(dir, { recursive: true }).map(String)
  .filter(rel => !rel.split(path.sep).some(part => part === 'node_modules' || part.startsWith('.')))
  .map(rel => path.join(dir, rel)).filter(isCode)

function envNamesIn(src) {
  const out = new Set()
  for (const re of ENV_READS) for (const m of src.matchAll(re)) out.add(m[1])
  for (const m of src.matchAll(ENV_DESTRUCTURE)) for (const part of m[1].split(',')) {
    const key = part.split(':')[0].split('=')[0].trim()
    if (/^[A-Z][A-Z0-9_]+$/.test(key)) out.add(key)
  }
  return out
}
function featureKeysIn(sql) {
  const code = sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
  return new Set([...code.matchAll(FEATURE_READS)].map(m => m[1]))
}

function wholeEnvReads() {
  return CODE_DIRS.flatMap(d => codeFiles(path.join(ROOT, d))).filter(f => WHOLE_ENV.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative(ROOT, f).split(path.sep).join('/'))
}

function scanned() {
  const found = new Map()
  const add = (name, file) => { const s = found.get(name) ?? new Set(); s.add(path.relative(ROOT, file).split(path.sep).join('/')); found.set(name, s) }
  for (const d of CODE_DIRS) for (const f of codeFiles(path.join(ROOT, d))) for (const n of envNamesIn(fs.readFileSync(f, 'utf8'))) add(n, f)
  for (const f of fs.readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql'))) {
    const p = path.join(MIGRATIONS, f)
    for (const k of featureKeysIn(fs.readFileSync(p, 'utf8'))) add(k, p)
  }
  return found
}

function tableRows(doc, heading) {
  const lines = doc.split(/\r?\n/).map(l => l.trimEnd())
  const at = lines.indexOf(`## ${heading}`)
  assert.ok(at >= 0, `找不到「${heading}」一節`)
  const rows = []
  for (const line of lines.slice(at + 1)) {
    if (line.startsWith('## ')) break
    if (!line.startsWith('|') || /^\|\s*(?:開關|名字)\s*\|/.test(line) || /^\|[-|\s]+\|$/.test(line)) continue
    if (!line.startsWith('| `') || !line.endsWith(' |')) { rows.push({ name: null, line, cells: [] }); continue }
    const cells = line.slice(1, -1).split(' | ').map(c => c.trim())
    rows.push({ name: cells[0].replace(/^`|`$/g, ''), cells })
  }
  return rows
}

function problemsOf(doc, found) {
  const out = []
  const all = { 開關: tableRows(doc, '開關'), 不是開關: tableRows(doc, '不是開關') }
  for (const [heading, rows] of Object.entries(all)) for (const r of rows.filter(r => r.name === null)) out.push(`「${heading}」有一列格式不對（第一欄要是反引號包住的名字、頭尾要有 |）：${r.line}`)
  const flags = all.開關.filter(r => r.name !== null)
  const plain = all.不是開關.filter(r => r.name !== null)
  const listed = [...flags, ...plain].map(r => r.name)
  for (const n of new Set(listed)) {
    const times = listed.filter(x => x === n).length
    if (times !== 1) out.push(`${n} 登記了 ${times} 列，兩張表加起來要剛好一列`)
  }
  for (const r of flags) {
    if (r.cells.length !== 6 || r.cells.some(c => !c)) out.push(`開關 ${r.name} 要填滿六欄`)
    else {
      if (!r.cells[2].startsWith('關')) out.push(`開關 ${r.name} 的預設要寫「關」，預設開的不列在這張表`)
      if (!/^#\d+$/.test(r.cells[4])) out.push(`開關 ${r.name} 的「負責打開的單」要寫一個單號`)
      const written = (r.cells[3].match(/`[^`]+`/g) ?? []).map(f => f.slice(1, -1)).sort()
      const reading = [...(found.get(r.name) ?? [])].sort()
      if (!written.length) out.push(`開關 ${r.name} 的「在哪裡讀」要寫至少一個程式檔（加反引號）`)
      for (const f of written.filter(f => !reading.includes(f))) out.push(`開關 ${r.name} 寫在 ${f} 讀，那個檔已經沒有讀它`)
      for (const f of reading.filter(f => !written.includes(f))) out.push(`開關 ${r.name} 在 ${f} 也有讀，「在哪裡讀」要補上`)
    }
  }
  for (const r of plain) if (r.cells.length !== 3 || r.cells.some(c => !c)) out.push(`不是開關的 ${r.name} 要填滿三欄`)
  for (const [n, files] of found) if (!listed.includes(n)) out.push(`程式讀了 ${n}（${[...files].join('、')}），要登記在 docs/預設關開關.md 的「開關」或「不是開關」`)
  for (const n of listed) if (!found.has(n)) out.push(`${n} 登記在 docs/預設關開關.md，但程式裡已經沒有讀它；開關打開或拿掉後要把那一列刪掉`)
  return out
}

const doc = fs.readFileSync(DOC, 'utf8')
const found = scanned()

test('#6873 掃描有抓到東西：Worker、Edge、帳號功能鍵三種讀法都有，掃描壞掉不會假綠', () => {
  for (const must of ['ASN_LINK_ENABLED', 'ASN_REQUIRE_SIGNED_ACCT', 'ASN_LINK_TOKEN_SECRET', 'JEV_PAIR_ENABLED', 'ai_wake_limit', 'web_idle_minutes']) assert.ok(found.has(must), must)
  assert.ok(found.get('ASN_LINK_TOKEN_SECRET').has('cloudflare/relay-proxy/worker.js'))
  assert.ok(found.size >= 30, `只掃到 ${found.size} 個名字`)
})

test('#6873 程式讀到的每個環境變數與帳號功能鍵都登記了，登記的每一個程式裡也還在', () => {
  assert.deepEqual(problemsOf(doc, found), [])
})

test('#6873 不准一次讀整包環境變數（Deno.env.toObject、Object.keys(env)），名字才掃得到', () => {
  assert.deepEqual(wholeEnvReads(), [])
  assert.ok(WHOLE_ENV.test('const all = Deno.env.toObject()') && WHOLE_ENV.test('for (const k of Object.keys(env)) {}'))
})

test('#6873 還原驗證：從表裡拿掉一列會紅', () => {
  const line = doc.split('\n').find(l => l.startsWith('| `ASN_LINK_ENABLED` |'))
  assert.ok(line)
  const problems = problemsOf(doc.replace(`${line}\n`, ''), found)
  assert.deepEqual(problems.filter(p => p.includes('ASN_LINK_ENABLED')).length, 1, problems.join('\n'))
})

test('#6873 還原驗證：程式多讀一個沒登記的開關會紅，Worker、Edge、migration 三種寫法都抓得到', () => {
  const samples = {
    'cloudflare/x.js': "if (env.ASN_NEW_FLAG !== '1') return",
    'supabase/functions/_shared/x.ts': 'const on = Deno.env.get("ASN_NEW_EDGE") === "1"',
    'supabase/functions/_shared/y.ts': 'export const NEW_ENV = "ASN_NEW_CONST"; const v = get("ASN_NEW_DEP")',
    'cloudflare/z.js': 'const { ASN_NEW_PICK, other: o, ASN_NEW_DEFAULT = "0" } = env; if (env?.ASN_NEW_OPT) {} if (env[`ASN_NEW_TICK`]) {}',
  }
  const more = new Map(found)
  for (const [file, src] of Object.entries(samples)) for (const n of envNamesIn(src)) more.set(n, new Set([file]))
  for (const k of featureKeysIn("-- features->'commented'\nselect t.features->'new_rollout' = 'true'::jsonb")) more.set(k, new Set(['supabase/migrations/x.sql']))
  const missing = problemsOf(doc, more).filter(p => p.startsWith('程式讀了'))
  assert.deepEqual(missing.map(p => p.split(' ')[1].split('（')[0]).sort(), ['ASN_NEW_CONST', 'ASN_NEW_DEFAULT', 'ASN_NEW_DEP', 'ASN_NEW_EDGE', 'ASN_NEW_FLAG', 'ASN_NEW_OPT', 'ASN_NEW_PICK', 'ASN_NEW_TICK', 'new_rollout'])
})

test('#6873 還原驗證：同一個名字登記兩列、開關不寫預設關、不寫單號、讀取位置已經沒有它，都會紅', () => {
  const plainRow = doc.split('\n').find(l => l.startsWith('| `JEV_URL` |'))
  assert.ok(problemsOf(doc.replace(plainRow, `${plainRow}\n${plainRow}`), found).some(p => p.includes('JEV_URL 登記了 2 列')))
  const row = doc.split('\n').find(l => l.startsWith('| `JEV_RANK_ENABLED` |'))
  const cases = [
    [row.replace('| 關：', '| 開：'), '預設要寫「關」'],
    [row.replace('| #230 |', '| 之後 |'), '要寫一個單號'],
    [row.replace('`supabase/functions/_shared/wake_rank.ts`', '`supabase/functions/_shared/jev_pair.ts`'), '那個檔已經沒有讀它'],
    [row.replace('`supabase/functions/_shared/wake_rank.ts`', '`supabase/functions/_shared/wake_rank.ts`、`supabase/functions/_shared/jev_pair.ts`'), '那個檔已經沒有讀它'],
    [row.replace('`supabase/functions/_shared/wake_rank.ts`', 'wake_rank.ts'), '要寫至少一個程式檔'],
    [row.replace('| `JEV_RANK_ENABLED` |', '| JEV_RANK_ENABLED |'), '有一列格式不對'],
  ]
  const two = doc.split('\n').find(l => l.startsWith('| `ASN_LINK_TOKEN_SECRET` |'))
  assert.ok(problemsOf(doc.replace(two, two.replace('、`cloudflare/relay-proxy/worker.js`', '')), found).some(p => p.includes('cloudflare/relay-proxy/worker.js 也有讀')))
  for (const [bad, want] of cases) assert.ok(problemsOf(doc.replace(row, bad), found).some(p => p.includes(want)), want)
})
