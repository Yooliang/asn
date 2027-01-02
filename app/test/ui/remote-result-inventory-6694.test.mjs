import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'
import { isRustTestFile, rustProd, rustShape } from '../helpers/rust-source-scan.mjs'
import { stripSlashComments, stripSqlComments } from '../helpers/name-key-strip.mjs'
import { sqlDefinitions } from '../helpers/name-key-sql.mjs'
import { closingParen } from '../helpers/name-key-parens.mjs'
import { handleNodePartnerOpAction } from '../../../supabase/functions/_shared/partner_ops.ts'
import { handleAcctAction } from '../../../supabase/functions/_shared/account_switch.ts'
import { handleSecretAction } from '../../../supabase/functions/_shared/secret_remote.ts'
import { setupStateOf } from '../../ui/lib/mobile/mobile-setup.mjs'
import { mineFromStatus } from '../../ui/lib/update/remote-update.mjs'
import { runAcctSwitch } from '../../ui/lib/mobile/mobile-acct.mjs'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const DOC = 'docs/多語系盤點-送到別台的結果句.md'
const SRC = 'app/src-tauri/src/'
const MIGRATIONS = 'supabase/migrations'
const RELAY = 'supabase/functions/relay/index.ts'
const RENAMED_AT = '20261023040000'
const LISTED_DIRS = ['bridge/partner_ops', 'shell/login_phone', 'accounts/acct_remote']
const OUT_HEAD = ['路', '內容', '哪一台組', '送出的程式', '送出的欄位', '後台動作與程式', '後台讀的欄位', '資料庫函式', '函式的參數', '寫進的表', '寫進的欄', '多送代碼欄位']
const BACK_HEAD = ['路', '查詢動作', '資料庫函式', '每筆回傳的欄位', '顯示那台再挑一次欄位的程式', '組成畫面字的程式', '在哪個畫面']
const SELF_HEAD = ['路', '資料庫函式', '句子', '給的代碼', '什麼時候']
const COMPARE_HEAD = ['句子', '組句的檔', '判斷的檔', '判斷來做什麼']
const SENT_HEAD = ['句子（程式裡的寫法）', '在哪裡組', '哪一台組', '路', '在畫面哪裡', '多送代碼欄位', '帶進句子的值']
const LOCAL_HEAD = ['句子（程式裡的寫法）', '在哪裡組', '去向']
const BROUGHT_HEAD = ['檔', '函式或常數', '中文句數', '什麼時候']
const DROPPED = '會丟'
const KEPT = '不會丟'
const KEPT_INSIDE = '最外層會丟，`result` 裡不丟'
const EXTRA = 'code'
const MARK = 'mark:extra_value_6694'
const UUID = '11111111-1111-4111-8111-111111111111'

const read = rel => fs.readFileSync(path.join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')
const exists = rel => fs.existsSync(path.join(REPO, rel))
const located = rel => [rel, SRC + rel].find(exists) ?? null
const doc = read(DOC)
const fail = errs => `\n${errs.join('\n')}`
const sorted = list => [...new Set(list)].sort()

const cellsOf = line => (/^\|.*\|$/.test(line) ? line.slice(1, -1).split(/(?<!\\)\|/).map(s => s.trim().replace(/\\\|/g, '|')) : null)
const ticks = cell => [...cell.matchAll(/`([^`]+)`/g)].map(m => m[1])
const sentence = cell => cell.slice(1, -1)
function tablesOf(head) {
  const lines = doc.split('\n')
  const rows = []
  let file = null
  lines.forEach((line, at) => {
    file = /^#### `([^`]+)`/.exec(line)?.[1] ?? file
    if (cellsOf(line)?.join('|') !== head.join('|')) return
    for (let i = at + 2; cellsOf(lines[i] ?? ''); i++) rows.push({ file, cells: cellsOf(lines[i]), at: `${DOC} 第 ${i + 1} 行` })
  })
  assert.ok(rows.length, `${DOC} 找不到表頭逐字是「| ${head.join(' | ')} |」的表，或表是空的`)
  const odd = rows.filter(r => r.cells.length !== head.length).map(r => `${r.at}：要 ${head.length} 欄，現在 ${r.cells.length} 欄`)
  assert.deepEqual(odd, [], fail(odd))
  return rows
}

function braced(code, shape, from) {
  let depth = 0
  for (let i = shape.indexOf('{', from); i >= 0 && i < shape.length; i++) {
    if (shape[i] === '{') depth++
    else if (shape[i] === '}' && --depth === 0) return code.slice(from, i + 1)
  }
  return ''
}
const declared = (code, name) => new RegExp(`(?<!\\w)(?:fn|function|const|static)\\s+${name}(?!\\w)`).test(code)
const codeOf = rel => (rel.endsWith('.rs') ? rustProd : rel.endsWith('.sql') ? stripSqlComments : stripSlashComments)(read(rel))
function rustFn(rel, name) {
  const code = rustProd(read(rel))
  const shape = rustShape(code)
  const at = new RegExp(`(?<!\\w)fn\\s+${name}(?!\\w)`).exec(shape)
  assert.ok(at, `${rel} 找不到函式 ${name}`)
  return braced(code, shape, at.index)
}
const LOGGED = /elog!|\.line\(|\.log\)?\(|_log\(|\.note\(|unreadable\(/
const chinese = text => /\p{Script=Han}/u.test(text)
function blockEnd(shape, from, isFn) {
  let depth = 0
  for (let i = from; i < shape.length; i++) {
    if ('{[('.includes(shape[i])) depth++
    else if ('}])'.includes(shape[i])) { if (--depth === 0 && isFn && shape[i] === '}') return i + 1 }
    else if (shape[i] === ';' && depth === 0) return i + 1
  }
  return shape.length
}
const TABLE = JSON.parse(read('shared/i18n/zh-Hant.json'))
const keyed = lit => TABLE[lit] ?? TABLE[`${lit}_other`] ?? lit
const rustTexts = new Map()
function textsOf(rel) {
  if (rustTexts.has(rel)) return rustTexts.get(rel)
  const code = rustProd(read(rel))
  const shape = rustShape(code)
  const owners = [...shape.matchAll(/(?<![\w'])(fn|const|static)\s+([\p{L}_][\p{L}\p{N}_]*)/gu)]
    .map(m => ({ name: m[2], from: m.index, to: blockEnd(shape, m.index + m[0].length, m[1] === 'fn') }))
  const lines = code.split('\n')
  const texts = []
  for (const m of code.matchAll(/'"'|r(#*)"([\s\S]*?)"\1|"((?:[^"\\]|\\[\s\S])*)"/g)) {
    const text = keyed((m[2] ?? m[3] ?? '').replace(/\\\n\s*/g, ''))
    if (!chinese(text)) continue
    const line = lines[code.slice(0, m.index).split('\n').length - 1]
    texts.push({ text, logged: LOGGED.test(line), names: owners.filter(o => o.from <= m.index && m.index < o.to).map(o => o.name) })
  }
  rustTexts.set(rel, texts)
  return texts
}
const jsonKeys = code => sorted([...code.matchAll(/"(\w+)"\s*:/g), ...code.matchAll(/\["(\w+)"\]\s*=(?!=)/g)].map(m => m[1]))

const migrations = fs.readdirSync(path.join(REPO, MIGRATIONS)).filter(f => f.endsWith('.sql')).sort()
  .map(file => ({ file, code: stripSqlComments(read(`${MIGRATIONS}/${file}`)) }))
const unquoted = text => text.replaceAll("''", "'")
const editsIn = code => [...code.matchAll(/^\s*\(\d+, '(\w+)', '((?:[^']|'')*)', '((?:[^']|'')*)'\),?$/gm)].reduce((all, [, fn, from, to]) => ({ ...all, [fn]: [...all[fn] ?? [], { from: unquoted(from), to: unquoted(to) }] }), {})
const PARAM = /\b(p_\w+) (?:text|jsonb|boolean|uuid|integer)\b/g
function editedSql(def, file, { from, to }) {
  const names = text => [...text.matchAll(PARAM)].map(m => m[1])
  const parts = def.body.split(from)
  assert.ok(parts.length === 2 || parts.length === 1 && names(from).length > 0, `${file} 就地換的這段在 ${def.file} 的定義裡不是剛好一處：${from}`)
  return { file, body: parts.join(to), params: [...new Set([...def.params, ...names(to)])] }
}
function latestSql(name) {
  const old = name.replace(/^asn_relay_/, 'irori_relay_')
  let found = null
  for (const { file, code } of migrations) {
    for (const n of file < RENAMED_AT ? [name, old] : [name]) {
      for (const d of sqlDefinitions(code, `public.${n}`)) found = { file, body: code.slice(...d.range), params: d.params.map(p => p.name) }
    }
    for (const edit of editsIn(code)[name] ?? []) found = editedSql(found, file, edit)
  }
  assert.ok(found?.body, `${MIGRATIONS} 找不到資料庫函式 ${name} 的定義`)
  return found
}
function topLevel(text) {
  const parts = ['']
  let depth = 0
  let quoted = false
  for (const c of text) {
    if (c === "'") quoted = !quoted
    if (!quoted && c === '(') depth++
    if (!quoted && c === ')') depth--
    if (!quoted && depth === 0 && c === ',') parts.push('')
    else parts[parts.length - 1] += c
  }
  return parts.map(p => p.trim())
}
function columnsWritten(body, table) {
  const name = table.replace('.', '\\.')
  const inserts = [...body.matchAll(new RegExp(`insert\\s+into\\s+${name}\\s*\\(([^)]*)\\)`, 'gi'))].flatMap(m => m[1].split(',').map(s => s.trim()))
  const updates = [...body.matchAll(new RegExp(`update\\s+${name}\\s+set\\s+([\\s\\S]*?)\\s+where\\s`, 'gi'))].flatMap(m => topLevel(m[1]).map(p => /^(\w+)\s*=/.exec(p)?.[1] ?? p))
  return sorted([...inserts, ...updates])
}
function returnedKeys(body) {
  const keys = []
  for (const m of body.matchAll(/jsonb_build_object\s*\(/g)) {
    const open = m.index + m[0].length - 1
    const parts = topLevel(body.slice(open + 1, closingParen(body, open)))
    const names = parts.filter((p, i) => i % 2 === 0).map(p => /^'(\w+)'$/.exec(p)?.[1] ?? p)
    if (names.includes('detail') || names.includes('purpose')) keys.push(...names)
  }
  return sorted(keys)
}

const recorder = fields => {
  const seen = new Set()
  return { seen, body: new Proxy(fields, { get: (o, k) => { if (typeof k === 'string' && k !== 'then') seen.add(k); return o[k] } }) }
}
const depsOf = calls => ({ rpc: async (rpc, args) => { calls.push({ rpc, args }); return { data: { ok: true, id: UUID }, error: null } }, ring: async () => {} })
async function runInline(action, body, calls) {
  const code = stripSlashComments(read(RELAY))
  const shape = stripSlashComments(read(RELAY), { maskLiterals: 'blank' })
  const at = code.indexOf(`if (action === "${action}"`)
  assert.ok(at >= 0, `${RELAY} 找不到動作 ${action}`)
  const block = stripTypeScriptTypes(`async function run(action, req, db, me, json, console) {\n${braced(code, shape, at)}\n}`)
  const run = new Function(`${block}\nreturn run`)()
  const db = { rpc: async (rpc, args) => { calls.push({ rpc, args }); return { data: { ok: true }, error: null } } }
  return run(action, { method: 'POST', json: async () => body }, db, { id: 'N1' }, (status, out) => ({ status, body: out }), console)
}
const RESULT = { id: UUID, status: 'failed', detail: 'd', [EXTRA]: MARK }
const SECRET = { pub: 'A'.repeat(43), program: 'p', purpose: 'u', ttl: 120, [EXTRA]: MARK }
const RUNNERS = {
  asn_relay_setup_result: { fields: { ok: false, detail: 'd', replaced: 'r', params: { n: 1 }, replaced_code: 'a:b', [EXTRA]: MARK }, run: (b, calls) => runInline('asn_setup_result', b, calls) },
  asn_relay_asn_update_result: { fields: { ok: false, detail: 'd', params: { n: 1 }, [EXTRA]: MARK }, run: (b, calls) => runInline('asn_update_result', b, calls) },
  asn_relay_partner_op_result: { fields: { ...RESULT, result: {} }, inside: 'result', run: (b, calls) => handleNodePartnerOpAction(depsOf(calls), { id: 'N1' }, 'partner_op_result', b) },
  asn_relay_acct_switch_result: { fields: RESULT, run: (b, calls) => handleAcctAction(depsOf(calls), { id: 'N1' }, 'acct_switch_result', b) },
  asn_relay_secret_request: { fields: SECRET, run: (b, calls) => handleSecretAction(depsOf(calls), { id: 'N1' }, 'secret_request', b) },
  asn_relay_secret_request_link: { fields: { ...SECRET, link: 'https://claude.ai/oauth/authorize?x=1' }, run: (b, calls) => handleSecretAction(depsOf(calls), { id: 'N1' }, 'secret_request', b, UUID) },
}
async function through(rpc, fields) {
  const calls = []
  const { seen, body } = recorder(fields)
  await RUNNERS[rpc].run(body, calls)
  const call = calls.find(c => c.rpc === rpc)
  assert.ok(call, `後台動作沒有呼叫 ${rpc}，實際呼叫：${calls.map(c => c.rpc).join('、') || '沒有'}`)
  return { seen: sorted(seen), args: call.args }
}
async function verdictOf(rpc) {
  const { fields, inside } = RUNNERS[rpc]
  const outer = JSON.stringify((await through(rpc, fields)).args).includes(MARK)
  if (outer) return KEPT
  if (!inside) return DROPPED
  const { [EXTRA]: _, ...clean } = fields
  return JSON.stringify((await through(rpc, { ...clean, [inside]: { [EXTRA]: MARK } })).args).includes(MARK) ? KEPT_INSIDE : DROPPED
}

const REPICKED = {
  setupStateOf: () => Object.keys(setupStateOf([{ id: 'n', setup: { state: 'failed', detail: 'd', replaced: 'r', at: 'a', [EXTRA]: MARK } }], 'n')),
  mineFromStatus: () => Object.keys(mineFromStatus({ nodes: [{ id: 'n', update: { state: 'failed', detail: 'd', at: 'a', [EXTRA]: MARK } }] }).n),
  runAcctSwitch: async () => {
    const seen = new Set()
    const row = new Proxy({ id: '1', status: 'failed', detail: 'd', [EXTRA]: MARK }, { get: (o, k) => { seen.add(k); return o[k] } })
    const out = await runAcctSwitch({ acctSwitch: async () => ({ id: '1' }), acctStatus: async () => ({ switches: [row] }) }, 'n', 'e', { sleep: async () => {} })
    assert.equal(JSON.stringify(out).includes(MARK), false, 'runAcctSwitch 現在會把多的欄位帶到畫面，清單要改')
    return [...seen].filter(k => typeof k === 'string' && k !== 'id' && k !== 'then')
  },
  setup_device_fetch: () => jsonKeys(/json!\(\{ "state": "waiting"[^}]*\}\)/.exec(rustFn(`${SRC}accounts/account.rs`, 'setup_device_fetch'))?.[0] ?? ''),
  list_for_ui: () => jsonKeys(rustFn(`${SRC}secret_remote/confirm.rs`, 'list_for_ui')).filter(k => k !== 'requests'),
}
const REPICKED_WANT = {
  setupStateOf: ['state', 'detail', 'replaced'],
  mineFromStatus: ['state', 'detail'],
  runAcctSwitch: ['status', 'detail'],
  setup_device_fetch: ['state', 'status', 'detail'],
  list_for_ui: ['id', 'node_name', 'program', 'purpose', 'fingerprint', 'seconds_left', 'link', 'link_host'],
}

test('清單寫到的每一個檔與資料夾都存在', () => {
  const paths = sorted([...doc.matchAll(/`([\w./-]+\/[\w.-]+\.(?:rs|mjs|ts|sql|json|html)|[\w./-]+\/)`/g)].map(m => m[1]))
  assert.ok(paths.length > 60, `只讀到 ${paths.length} 個路徑，清單的寫法可能變了`)
  const gone = paths.filter(p => !located(p)).map(p => `${DOC} 寫的 ${p} 不存在：改名或刪掉了就一起改清單`)
  assert.deepEqual(gone, [], fail(gone))
})

test('清單寫的函式與常數在那支檔裡有宣告', () => {
  const pairs = [...doc.matchAll(/`([\w./-]+\/[\w.-]+\.(?:rs|mjs|ts))` 的 `(\w+)`/g)].map(m => [m[1], m[2]])
  for (const { file, cells } of [...tablesOf(SENT_HEAD), ...tablesOf(LOCAL_HEAD)]) for (const name of ticks(cells[1])) pairs.push([file, name])
  for (const { cells } of tablesOf(BROUGHT_HEAD)) for (const name of ticks(cells[1])) pairs.push([ticks(cells[0])[0], name])
  const codes = new Map()
  const bad = []
  for (const key of new Set(pairs.map(p => p.join('|')))) {
    const [file, name] = key.split('|')
    const rel = located(file)
    if (!rel) { bad.push(`${file} 不存在`); continue }
    if (!codes.has(rel)) codes.set(rel, codeOf(rel))
    if (!declared(codes.get(rel), name)) bad.push(`${file} 裡沒有宣告 ${name}：改名或搬走了就一起改清單`)
  }
  assert.deepEqual(sorted(bad), [], fail(sorted(bad)))
})

test('第五節每一句都還在寫的那個函式或常數裡', () => {
  const gone = []
  for (const { file, cells, at } of [...tablesOf(SENT_HEAD), ...tablesOf(LOCAL_HEAD)]) {
    const want = sentence(cells[0]).replaceAll('⏎', '\n')
    const texts = textsOf(located(file)).filter(t => t.text.includes(want))
    for (const name of ticks(cells[1])) {
      if (!texts.some(t => t.names.includes(name))) gone.push(`${at}：${file} 的 ${name} 沒有「${sentence(cells[0])}」了，句子改了、刪了或搬走了就一起改清單`)
    }
  }
  assert.deepEqual(gone, [], fail(gone))
})

test('第六節的句數和程式裡數出來的一樣', () => {
  const rows = tablesOf(BROUGHT_HEAD)
  const bad = []
  let total = 0
  for (const { cells, at } of rows) {
    const file = ticks(cells[0])[0]
    const names = ticks(cells[1])
    const found = new Set(textsOf(located(file)).filter(t => !t.logged && t.names.some(n => names.includes(n))).map(t => t.text))
    total += found.size
    const silent = names.filter(n => !textsOf(located(file)).some(t => t.names.includes(n)))
    if (silent.length) bad.push(`${at}：${file} 的 ${silent.join('、')} 裡沒有中文句`)
    if (String(found.size) !== cells[2]) bad.push(`${at}：${file} 寫 ${cells[2]} 句，程式裡是 ${found.size} 句：${[...found].join('／')}`)
  }
  assert.deepEqual(bad, [], fail(bad))
  assert.ok(doc.includes(`#6698 要一起給代碼的有這些，一共 ${total} 句`), `第六節的總數要改成 ${total} 句`)
})

test('結論寫的列數和第五節一樣', () => {
  const sent = tablesOf(SENT_HEAD)
  const routes = ['路1', '路2', '路3', '路4', '路5', '路6']
  const odd = sent.filter(r => !routes.includes(r.cells[3])).map(r => `${r.at}：路寫「${r.cells[3]}」，一列只寫一條路`)
  assert.deepEqual(odd, [], fail(odd))
  const each = routes.map(r => `${r} ${sent.filter(s => s.cells[3] === r).length} 列`).join('、')
  const said = `送出去的有 ${sent.length} 列（${each}），另有 ${tablesOf(LOCAL_HEAD).length} 列在同一批檔裡但不送到別台`
  assert.ok(doc.includes(said), `第一節要寫「${said}」`)
})

test('三個來源資料夾底下的檔都列進逐句清單', () => {
  const listed = new Set([...doc.matchAll(/^#### `([^`]+)`/gm)].map(m => m[1]))
  const missing = LISTED_DIRS.flatMap(dir => fs.readdirSync(path.join(REPO, SRC, dir), { recursive: true })
    .map(f => `${dir}/${String(f).replaceAll('\\', '/')}`)
    .filter(f => f.endsWith('.rs') && !f.split('/').some(p => p === 'tests' || isRustTestFile(p)) && !listed.has(f)))
  assert.deepEqual(missing, [], `\n這些檔沒有列進 ${DOC} 第五節：\n${missing.join('\n')}`)
})

test('送出去：橋送的、後台讀的、交給資料庫的、寫進表的欄位都和清單一樣', async () => {
  const rows = tablesOf(OUT_HEAD)
  assert.deepEqual(sorted(rows.map(r => ticks(r.cells[7])[0])), sorted(Object.keys(RUNNERS)), '每條路都要有一列，也都要有真的跑後台的方法')
  for (const { cells, at } of rows) {
    const [file, fn] = ticks(cells[3])
    const rpc = ticks(cells[7])[0]
    const same = (what, got, want) => assert.deepEqual(sorted(got), sorted(want), `${at}（${cells[0]}）的「${what}」和程式不一樣：程式是 ${sorted(got).join('、')}。改了程式就一起改清單，多送代碼會不會丟也要重看`)
    same('送出的欄位', jsonKeys(rustFn(SRC + file, fn)), ticks(cells[4]))
    const { seen, args } = await through(rpc, RUNNERS[rpc].fields)
    same('後台讀的欄位', seen, ticks(cells[6]))
    same('函式的參數', Object.keys(args), ticks(cells[8]))
    const lost = ticks(cells[4]).filter(k => typeof RUNNERS[rpc].fields[k] === 'string' && !Object.values(args).includes(RUNNERS[rpc].fields[k]))
    assert.deepEqual(lost, [], `${at}（${cells[0]}）：後台收了 ${lost.join('、')} 卻沒有交給 ${rpc}`)
    const sql = latestSql(rpc)
    same(`函式的參數（${sql.file}）`, sql.params, ticks(cells[8]))
    same(`寫進的欄（${sql.file}）`, columnsWritten(sql.body, ticks(cells[9])[0]), ticks(cells[10]))
  }
})

test('多送一個欄位會不會丟：真的跑後台，和清單每一列的結論一樣', async () => {
  const byRoute = new Map()
  for (const { cells, at } of tablesOf(OUT_HEAD)) {
    const got = await verdictOf(ticks(cells[7])[0])
    assert.equal(cells[11], got, `${at}（${cells[0]}）寫「${cells[11]}」，真的跑後台是「${got}」`)
    assert.equal(byRoute.get(cells[0]) ?? got, got, `${cells[0]} 有兩種結論`)
    byRoute.set(cells[0], got)
  }
  const bad = tablesOf(SENT_HEAD).filter(({ cells }) => byRoute.has(cells[3]) && cells[5] !== byRoute.get(cells[3]))
    .map(({ cells, at }) => `${at}：${cells[3]} 寫「${cells[5]}」，應該是「${byRoute.get(cells[3])}」`)
  assert.deepEqual(bad, [], fail(bad))
})

test('查回來：資料庫函式回傳的欄位和清單一樣，顯示那台再挑一次的欄位也沒變', async () => {
  const names = new Set()
  for (const { cells, at } of tablesOf(BACK_HEAD)) {
    const { file, body } = latestSql(ticks(cells[2])[0])
    const got = returnedKeys(body)
    assert.deepEqual(got, sorted(ticks(cells[3])), `${at}（${cells[0]}）的「每筆回傳的欄位」和 ${file} 不一樣：程式是 ${got.join('、')}`)
    const again = ticks(cells[4])[1]
    if (again) names.add(again)
  }
  assert.deepEqual(sorted(names), sorted(Object.keys(REPICKED)), '清單寫的「再挑一次欄位的程式」和這裡會核對的不一樣')
  for (const name of names) {
    assert.deepEqual(sorted(await REPICKED[name]()), sorted(REPICKED_WANT[name]), `${name} 挑的欄位變了：看清單第一、二節寫的「會再挑一次」還對不對，一起改`)
  }
})

test('後台自己填的句子、拿中文句判斷的句子，兩邊都還在', () => {
  const bad = []
  for (const { cells, at } of tablesOf(SELF_HEAD)) {
    const { file, body } = latestSql(ticks(cells[1])[0])
    if (!body.includes(`'${sentence(cells[2])}'`)) bad.push(`${at}：${file} 的 ${ticks(cells[1])[0]} 沒有這句了`)
    const codes = sorted([...body.matchAll(/'([a-z][a-z0-9_]*:[a-z][a-z0-9_]*)'/g)].map(m => m[1]))
    const given = ticks(cells[3])
    if (given.length ? !codes.includes(given[0]) : codes.length > 0) bad.push(`${at}寫的代碼是「${cells[3]}」，${file} 的 ${ticks(cells[1])[0]} 裡是「${codes.join('、') || '沒有'}」`)
  }
  for (const { cells, at } of tablesOf(COMPARE_HEAD)) {
    for (const file of [...ticks(cells[1]), ...ticks(cells[2])]) {
      if (!codeOf(located(file)).includes(sentence(cells[0]))) bad.push(`${at}：${file} 沒有「${sentence(cells[0])}」了，組句的和判斷的對不上`)
    }
  }
  assert.deepEqual(bad, [], fail(bad))
})
