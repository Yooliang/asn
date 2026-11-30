// #2479 名字當鍵守門：認人一律用夥伴代號。掃整個 repo 的 Rust、JS、TS、SQL、Kotlin，抓「拿名字比對、當鍵、找人」的寫法。
// 擋常見寫法；正規式看不出來的寫法由一審看。
// 規則 R1～R7 見 helpers/name-key-rules.mjs；R8 是名字入口的呼叫處登記（測試裡的呼叫免登記）。
//  - 基準分區放在 test/name-key-baseline/<區塊>.json（區塊：core、launch、ops-cli、ui、supabase、tests）：
//    多了紅、少了沒同步改也紅，只准減少。推 main 那一輪「少了」只警告，PR 上照舊要同步。
//  - not-partner.json：不是夥伴名的命中（程序、工具、設備名），逐條寫理由，只准減少；程式裡的註記不能豁免。
//  - entries.json：核准的名字入口（資料檔，允許值寫死在 helpers/name-key-entries.mjs）、SQL 切點、R8 呼叫登記。
//  - redefine.json：函式重定義與呼叫既有函式的放行（helpers/name-key-redefine.mjs）；moves.json：搬檔、拆檔放行（helpers/name-key-moves.mjs）。
//  - 和 PR base 比（ASN_HINT_BASE 機制，見 helpers/pr-base.mjs）：基準與清單每一筆都不能比 base 多；base 還沒有這個資料夾就略過。
//    切點以內、但 base 上沒有的 migration 一樣要掃。
//  - ASN_GOLDEN_UPDATE=1：只把基準改小；整個資料夾一份區塊基準都沒有時（第一次建立）才照掃描結果寫出。
//  - ASN_NAME_KEY_REPORT=R2（或 R2:core、all）：印出命中的行，查問題用。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveBaseRef, existsAt, showAt, isMainPush } from './helpers/pr-base.mjs'
import { RULE_IDS, sqlFunctionRanges } from './helpers/name-key-rules.mjs'
import { stripSlashComments, stripSqlComments, stripHtmlComments } from './helpers/name-key-strip.mjs'
import { BLOCKS, MIGRATIONS, EXEMPT_OLD_MIGRATION, blockOf, isScanned, scanSources, readRepo, readMigrations, migrationsAt } from './helpers/name-key-scan.mjs'
import {
  applyNotPartner, checkNotPartner, countBlock, diffRules, overMessage, underMessage, shrinkRules, shrinkNotPartner,
  rulesGrowth, grownRows, growthMessage, notPartnerGrowth, serializeBlock, serializeNotPartner, applyPending, pendingGrowth, lagging,
} from './helpers/name-key-compare.mjs'
import { ALLOWED_ENTRIES, checkEntries, entriesChanges, callRows, diffCalls } from './helpers/name-key-entries.mjs'
import { applyAllowances, callRanges, definitionOf } from './helpers/name-key-redefine.mjs'
import { checkMoves, excuseMoves } from './helpers/name-key-moves.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.join(root, '..', '..')
const DIR = path.join(root, 'test', 'name-key-baseline')
const DIR_GIT = 'relay/asn/test/name-key-baseline'
const NOTE = '#2479 名字當鍵的現有寫法（規則 → 檔 → 處數）。只准減少；見 test/name-key-guard.test.mjs'

const readJson = name => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'))
const hasFile = name => fs.existsSync(path.join(DIR, name))
const entries = readJson('entries.json')
const notPartner = readJson('not-partner.json')
const redefine = readJson('redefine.json')
const moves = readJson('moves.json')
const base = resolveBaseRef(root)
const baseMigrations = base.ref ? migrationsAt(REPO, base.ref) : null
const sources = readRepo(REPO, entries, { baseMigrations })
const scan = scanSources(sources, entries, { baseMigrations })
const named = applyNotPartner(scan.hits, notPartner.entries)
const stale = named.stale
const readBaseline = () => Object.fromEntries(BLOCKS.map(b => [b, hasFile(`${b}.json`) ? readJson(`${b}.json`) : { rules: {} }]))
const { rest, errors: allowanceErrors } = applyAllowances(redefine.entries, named.rest,
  { migrations: readMigrations(REPO), sources, cutoff: entries.migrationCutoff, baseline: readBaseline() })

// 「少了」：PR 與本機紅，推 main 只警告
function reportLagging(t, messages, hint) {
  const { fail, warn } = lagging(messages, isMainPush())
  for (const m of warn) { t.diagnostic(m); console.log(`::warning::${m.replace(/\n/g, ' ')}`) }
  assert.ok(fail.length === 0, fail.length ? `${fail.join('\n')}\n${hint}` : '')
}

// 只准縮減的更新（hint-classes 同一個慣例）
if (process.env.ASN_GOLDEN_UPDATE === '1') {
  const write = (name, text) => {
    const file = path.join(DIR, name)
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== text) fs.writeFileSync(file, text)
  }
  const first = BLOCKS.every(b => !hasFile(`${b}.json`))
  for (const b of BLOCKS) {
    const now = countBlock(rest, b)
    if (first) write(`${b}.json`, serializeBlock(NOTE, now))
    else if (hasFile(`${b}.json`)) { const g = readJson(`${b}.json`); write(`${b}.json`, serializeBlock(g.note, shrinkRules(g.rules, now))) }
  }
  const kept = shrinkNotPartner(notPartner.entries, scan.hits)
  if (JSON.stringify(kept) !== JSON.stringify(notPartner.entries)) write('not-partner.json', serializeNotPartner(notPartner.note, kept))
}

const report = process.env.ASN_NAME_KEY_REPORT
if (report) {
  const [rule, block] = report.split(':')
  for (const h of rest) if ((rule === 'all' || h.rule === rule) && (!block || h.block === block)) console.log(`${h.rule} [${h.block}] ${h.file}:${h.line}  ${h.text.slice(0, 150)}`)
}

const baseline = readBaseline()   // 更新模式可能剛改寫過，重讀

test('#2479 前提：掃得到各語言的檔案，基準各區都在（否則守門是空的）', t => {
  const min = { rs: 300, js: 500, html: 5, kt: 8 }
  for (const [lang, n] of Object.entries(min)) assert.ok((scan.files[lang] ?? 0) >= n, `${lang} 只掃到 ${scan.files[lang] ?? 0} 個檔`)
  assert.deepEqual(fs.readdirSync(DIR).sort(), [...BLOCKS.map(b => `${b}.json`), 'entries.json', 'moves.json', 'not-partner.json', 'redefine.json'].sort(), '基準資料夾的檔案固定這幾個')
  for (const b of BLOCKS) for (const [rule, files] of Object.entries(baseline[b].rules)) {
    assert.ok(RULE_IDS.includes(rule), `${b}.json 有不認得的規則 ${rule}`)
    for (const [f, n] of Object.entries(files)) assert.ok(Number.isInteger(n) && n > 0, `${b}.json ${rule} ${f} 的處數要是正整數`)
  }
  const per = RULE_IDS.map(r => `${r}=${scan.hits.filter(h => h.rule === r).length}（清單放行後 ${rest.filter(h => h.rule === r).length}）`)
  t.diagnostic(`掃描檔數 ${JSON.stringify(scan.files)}`)
  t.diagnostic(`各規則命中 ${per.join('、')}、R8=${scan.calls.length}`)
  for (const b of BLOCKS) t.diagnostic(`${b}：${RULE_IDS.map(r => `${r}=${rest.filter(h => h.block === b && h.rule === r).length}`).join(' ')}`)
})

const diffBlock = block => {
  const now = countBlock(rest, block)
  return diffRules(applyPending(baseline[block].rules, now, entries.pending), now)
}
for (const block of BLOCKS) {
  test(`#2479 ${block}：沒有新的名字當鍵寫法`, () => {
    const { over } = diffBlock(block)
    assert.ok(over.length === 0, over.length ? overMessage(over, rest, block) : '')
  })
  test(`#2479 ${block}：基準跟程式同步（少了要把基準改小）`, t => {
    const { under } = diffBlock(block)
    reportLagging(t, under.length ? [underMessage(under, block)] : [], '')
  })
}

test('#2479 非夥伴名清單：每條有理由、而且都還用得到', t => {
  assert.deepEqual(checkNotPartner(notPartner.entries), [])
  reportLagging(t, stale, '清單比程式多：把處數改小或整條刪掉（ASN_GOLDEN_UPDATE=1 會代刪）')
})

test('#2479 放行清單：redefine.json 每一條都符合條件、moves.json 格式正確', () => {
  assert.deepEqual(allowanceErrors, [], `放行條件見 redefine.json 的 note；超出條件的請改用代號，或寄領隊另核`)
  assert.deepEqual(checkMoves(moves.entries), [])
})

test('#2479 入口名單資料檔：只有兩類入口、值在允許清單內、切點是版本號', () => {
  assert.deepEqual(checkEntries(entries, { fileExists: f => fs.existsSync(path.join(REPO, f)) }), [])
})

test('#2479 R8：名字入口的呼叫處都登記了', t => {
  const hint = '名字入口只准兩類（使用者打字、寄信位址）。新增呼叫要在 test/name-key-baseline/entries.json 的 calls 登記類別與理由；拿掉呼叫要同步刪登記'
  const rows = callRows(entries.calls, scan.calls)
  assert.deepEqual(rows.filter(r => r.now > r.registered).map(r => r.message), [], hint)
  reportLagging(t, rows.filter(r => r.now < r.registered).map(r => r.message), hint)
})

test('#2479 和 PR base 比：基準與清單只准減少、入口值與切點不准換（base 還沒有基準時略過）', t => {
  const { ref, skip } = base
  if (skip) { t.skip(skip); return }
  if (!existsAt(REPO, ref, DIR_GIT)) { t.skip(`${ref} 上還沒有名字當鍵的基準（第一次加入）`); return }
  // 資料夾在 base 上有、某一份沒有：當成空的，新檔裡的每一筆一樣要比
  const at = (name, empty) => (existsAt(REPO, ref, `${DIR_GIT}/${name}`) ? JSON.parse(showAt(REPO, ref, `${DIR_GIT}/${name}`)) : empty)
  const baseEntries = at('entries.json', entries)
  const baseBlocks = Object.fromEntries(BLOCKS.map(b => [b, at(`${b}.json`, { rules: {} })]))
  const rows = BLOCKS.flatMap(b => grownRows(baseBlocks[b].rules, baseline[b].rules, baseEntries.pending).map(r => ({ ...r, block: b })))
  const baseHits = file => (existsAt(REPO, ref, file) ? scanSources([{ file, text: showAt(REPO, ref, file) }], baseEntries).hits : [])
  const grew = excuseMoves(rows, moves.entries, { baseBlocks, headBlocks: baseline, headHits: rest, baseHits })
  assert.deepEqual(grew.map(r => `${r.block}.json ${growthMessage(r)}${r.why ? `（搬檔清單：${r.why}）` : ''}`), [],
    '區塊基準只准減少。搬檔、拆檔要在 test/name-key-baseline/moves.json 登記 from、to、reason；其他請改用代號')
  assert.deepEqual(notPartnerGrowth(at('not-partner.json', { entries: [] }).entries, notPartner.entries), [], 'not-partner.json 只准減少')
  assert.deepEqual(pendingGrowth(baseEntries.pending, entries.pending), [], 'entries.json 的 pending 只准減少')
  assert.deepEqual(entriesChanges(baseEntries, entries), [], 'entries.json 裡 base 已有的值不准換')
  assert.equal(entries.migrationCutoff, baseEntries.migrationCutoff, 'SQL 切點不准改（往後移就等於不掃新的 migration）')
})

// ── 掃描器的純邏輯（假資料；每條規則至少一個抓得到、一個不誤抓）──
const FAKE = { migrationCutoff: '20990101000000', rust: { files: [] }, js: { files: [], functions: [] }, sql: { functions: [] } }
const SRC = 'relay/asn/src-tauri/src'
const hitsOf = (file, text, entriesData = FAKE) => scanSources([{ file, text }], entriesData).hits
const count = (rule, file, text, entriesData) => hitsOf(file, text, entriesData).filter(h => h.rule === rule).length
const rs = (rule, text) => count(rule, `${SRC}/bridge/x.rs`, text)
const js = (rule, text) => count(rule, 'relay/asn/ui/lib/x.mjs', text)

test('#2479 R1：same_name 呼叫抓得到；宣告、註解、名字裡剛好含這幾個字的函式不算', () => {
  assert.equal(rs('R1', 'fn a(){ if same_name(a, b) || crate::bridge::name_gate::same_name(c, d) {} }'), 2)
  assert.equal(rs('R1', 'pub fn same_name(a: &str, b: &str) -> bool { true }\n// same_name(a, b)\nfn _q4_照_same_name() {}'), 0)
})

test('#2479 R2：左邊、右邊、JSON 取值、Some(name) 都抓得到', () => {
  for (const line of ['w.name == x', 'x != w.name', 'e.name.trim() == n', 'v.get("name") == Some(name)', 'x["window"] == n', '*n == name', 's.name().as_str() != y', 'a.partner.name == b']) {
    assert.equal(rs('R2', `fn a(){ if ${line} {} }`), 1, line)
  }
  assert.equal(rs('R2', 'fn a(){ if w.name == other.name {} }'), 1, '一個比對算一次')
  for (const line of ['a.agent === f.agent', "m.to_agent === me", 'x?.name !== peer', 'f.agent?.trim() === n']) assert.equal(js('R2', `const k = ${line}`), 1, line)
  assert.equal(count('R2', 'relay/asn/ui/m.html', '<i v-if="f.agent === cur">'), 1, '樣板屬性裡的比對')
})

test('#2479 R2：型別檢查、空值、程序與檔名字面、長度、函式呼叫、註解不誤抓', () => {
  for (const line of ["typeof a.name === 'string'", "a.name !== ''", 'a.agent === null', "p.name === 'wezterm-gui.exe'", 'n === name.length', 'x === name(1)', 'w.display_label === y', 'name => 1', 'a.name.length === 0']) {
    assert.equal(js('R2', `const k = ${line}`), 0, line)
  }
  assert.equal(rs('R2', 'fn a(){ if p.name == "services.exe" || name != "tests.rs" || w.name == None {} }\n// w.name == x\n/* a.name != b */'), 0)
  assert.equal(js('R2', '// a.name === b\n/* x.agent !== y */\nconst u = "http://x" // z.name === 1'), 0)
})

test('#2479 R3：*_named、by_name、pick_*(…name 抓得到；Windows API 與字串裡的工具名不算', () => {
  assert.equal(rs('R3', 'fn live_pid_named(){} let by_name = 1; let p = pick_session_pid(&s, name, f);'), 3)
  assert.equal(rs('R3', 'GetNamedPipeClientProcessId(h); let t = "find_by_name"; fn assert_named_new(){} pick_one(a, b);'), 0)
  assert.equal(js('R3', 'resolvePidByName(n); sessionNamed(n); pickWindow(list, windowName)'), 3)
  assert.equal(js('R3', 'isRenamed; pickColor(list)'), 0)
})

test('#2479 R4：只看 bridge、launch、cli 裡以字串當鍵的表', () => {
  const t = 'struct S { a: HashMap<String, u8>, b: std::collections::BTreeSet<String>, c: HashMap<(String, u8), u8>, d: HashMap::<String, u8> }'
  for (const dir of ['bridge', 'launch', 'cli']) assert.equal(count('R4', `${SRC}/${dir}/x.rs`, t), 4, dir)
  assert.equal(count('R4', `${SRC}/settings/x.rs`, t), 0)
  assert.equal(rs('R4', 'struct S { a: HashMap<u32, String>, b: HashSet<PartnerId> }'), 0)
})

test('#2479 R5：函式與閉包的名字參數抓得到；欄位、字串裡的簽名、別的型別不算', () => {
  assert.equal(rs('R5', "fn a<T: Fn(u8)>(x: u8, name: &str, partner: String) {}\nfn b<'a>(window: &'a str,\n    agent: Option<&str>) -> bool {}\nlet f = |target: &str| 1;"), 5)
  assert.equal(rs('R5', 'struct S { name: String, agent: Option<String> }\nlet s = "fn x(name: &str)"; fn c(file_name: &str, name: &Path, _name: &str, partner_id: &PartnerId) {}'), 0)
  const kt = 'relay/asn/src-tauri/gen/android/app/src/main/java/X.kt'
  assert.equal(count('R5', kt, 'private fun pick(ctx: Context, name: String): Boolean = true\nclass C(val label: String)'), 1)
})

test('#2479 R6：用名字組鍵抓得到；用代號組的不算', () => {
  assert.equal(js('R6', 'friendId(m.id, a.name); friendId(f.node, String(d.newName ?? x).trim()); const k = `n:${node}/${agent}`; const w = `${node}~${me}`; const z = `${f.node}${SEP}${f.agent}`'), 5)
  assert.equal(js('R6', 'friendId(node, partnerId); const k = `column:${x}/y`; const u = `${a}/${b}`'), 0)
})

test('#2479 R7：切點之後的 migration 與 Edge 抓得到；切點以前的、其他位置的 JS、比較運算不算', () => {
  const sql = "create or replace function public.f(p_name text, p_agent text) returns void language sql as $$\n  update t set current_name = p_name where to_agent = p_agent;\n  -- p_window_name\n$$;"
  assert.equal(count('R7', 'supabase/migrations/20990102000000_new.sql', sql), 6)
  assert.equal(count('R7', 'supabase/migrations/20990101000000_cut.sql', sql), 0, '切點那一支不掃')
  assert.equal(count('R7', 'supabase/migrations/20200101000000_old.sql', sql), 0)
  assert.equal(count('R7', 'supabase/sql/rollback/20990102000000_new_down.sql', sql), 0, '回復檔是歷史定義')
  assert.equal(count('R7', 'supabase/functions/relay/index.ts', 'rpc("x", { p_agent: agent, p_window_name: w, p_node: n })'), 2)
  assert.equal(count('R7', 'supabase/functions/relay/index.ts', 'if (r.to_agent === a) {}'), 0)
  assert.equal(count('R7', 'relay/asn/ui/lib/x.mjs', 'const p_name = 1'), 0)
})

test('#2479 R7：入口名單列的 SQL 函式本體放行，同一檔別的函式照抓', () => {
  const sql = "create or replace function relay.partner_resolve(p_node text, p_name text) returns text language sql as $$ select p_name $$;\ncreate function public.other(p_name text) returns text language sql as $$ select 1 $$;"
  const allow = { ...FAKE, sql: { functions: ['relay.partner_resolve'] } }
  assert.equal(count('R7', 'supabase/migrations/20990102000000_new.sql', sql), 3)
  assert.equal(count('R7', 'supabase/migrations/20990102000000_new.sql', sql, allow), 1)
  assert.equal(sqlFunctionRanges(sql, ['relay.partner_resolve']).length, 1)
})

test('#2479 R8：呼叫處抓得到、宣告不算；沒登記、登記多於實際都紅；入口檔本身不掃', () => {
  const file = `${SRC}/bridge/x.rs`
  const text = 'fn resolve_typed(&self) {}\nfn a(d: &D){ d.resolve_typed(x); d.resolve_address(None, y); }'
  const { calls } = scanSources([{ file, text }], FAKE)
  assert.deepEqual(calls.map(c => c.fn).sort(), ['resolve_address', 'resolve_typed'])
  assert.equal(diffCalls([], calls).length, 2)
  const reg = calls.map(c => ({ file, fn: c.fn, count: 1, kind: 'typed', why: '假資料' }))
  assert.deepEqual(diffCalls(reg, calls), [])
  assert.equal(diffCalls(reg, []).length, 2, '拿掉呼叫沒刪登記')
  const web = { ...FAKE, js: { files: [], functions: ['resolveTyped'] } }
  assert.equal(scanSources([{ file: 'relay/asn/ui/lib/y.mjs', text: 'export function resolveTyped(x) {}\nresolveTyped(a)' }], web).calls.length, 1)
  const entry = `${SRC}/partner/resolve.rs`
  const own = scanSources([{ file: entry, text: 'fn t(){ same_name(a, b); d.resolve_typed(x); }' }], { ...FAKE, rust: { files: [entry] } })
  assert.deepEqual([own.hits.length, own.calls.length], [0, 0])
})

test('#2479 區塊分法與要掃的檔', () => {
  const cases = {
    [`${SRC}/bridge/core.rs`]: 'core', [`${SRC}/lib.rs`]: 'core', [`${SRC}/launch/term.rs`]: 'launch', [`${SRC}/cli/send.rs`]: 'ops-cli',
    [`${SRC}/bridge/partner_ops.rs`]: 'ops-cli', [`${SRC}/bridge/engines/pi.rs`]: 'ops-cli', 'relay/asn/ui/list.js': 'ui', 'supabase/functions/relay/index.ts': 'supabase',
    'relay/pi-extension/a.test.mjs': 'tests', [`${SRC}/bridge/tests/a_it.rs`]: 'tests', [`${SRC}/settings/raw_tests.rs`]: 'tests',
    'supabase/functions/_shared/a_test.ts': 'tests', 'tests/a_sql.test.mjs': 'tests',
  }
  for (const [f, b] of Object.entries(cases)) assert.equal(blockOf(f), b, f)
  assert.equal(isScanned('relay/asn/ui/vendor/vue.js', FAKE.migrationCutoff), false)
  assert.equal(isScanned('relay/asn/test/name-key-guard.test.mjs', FAKE.migrationCutoff), false)
  assert.equal(isScanned('docs/a.md', FAKE.migrationCutoff), false)
  assert.equal(isScanned('archive/relay-channel/channel.mjs', FAKE.migrationCutoff), false)
})

test('#2479 Rust 正式檔裡的測試模組算 tests 區，前後的正式碼算原區，行號不變', () => {
  const text = 'fn a(){ w.name == x; }\n#[cfg(test)]\nmod tests {\n  fn t(){ w.name == y; }\n}\nfn b(){ w.name == z; }\n'
  assert.deepEqual(hitsOf(`${SRC}/launch/x.rs`, text).filter(h => h.rule === 'R2').map(h => [h.block, h.line]).sort(), [['launch', 1], ['launch', 6], ['tests', 4]])
})

test('#2479 去註解：字串、樣板字串、正規式字面裡的 // 與 /* 不會吃掉後面的程式；行數不變', () => {
  const src = "const a = 'http://x'; const r = /[/*]\\/\\//g\nconst t = `//${a /* c */}/*`; if (x.name === y) {} // z.name === 1\n"
  const out = stripSlashComments(src)
  assert.equal(out.length, src.length)
  assert.ok(out.includes('x.name === y') && out.includes('/[/*]') && out.includes('`//${'))
  assert.ok(!out.includes('z.name') && !out.includes(' c '))
  assert.ok(stripSlashComments('const q = a / 2 // x.name\n/* y */ b').includes('b'))
  assert.ok(!stripSqlComments("select '--x' -- p_name\n/* p_agent */").includes('p_'))
  assert.ok(stripSqlComments("select '--x'").includes('--x'))
  const html = stripHtmlComments('<!-- a.name === b --><p :t="f.agent === c">don\'t</p><script>// d.name\nf()</script>')
  assert.ok(html.includes('f.agent === c') && html.includes('f()') && !html.includes('a.name') && !html.includes('d.name'))
})

// ── 比對的純邏輯（本機沒有 base 時，和 base 比的那幾條靠這裡守）──
const H = (rule, file, text, block = 'core') => ({ rule, file, text, block, line: 1 })
const NP = (over = {}) => ({ rule: 'R2', file: 'a.rs', text: 'p.name == WEZ', count: 1, reason: '程序名', ...over })

test('#2479 比對：多了、少了各抓得到；訊息寫明規則、檔、行、怎麼改', () => {
  const hits = [H('R2', 'a.rs', 'w.name == x'), H('R2', 'a.rs', 'w.name == y')]
  const d = diffRules({ R2: { 'a.rs': 1 }, R1: { 'b.rs': 1 } }, countBlock(hits, 'core'))
  assert.deepEqual(d.over.map(r => [r.rule, r.file, r.base, r.now]), [['R2', 'a.rs', 1, 2]])
  assert.deepEqual(d.under.map(r => [r.rule, r.file]), [['R1', 'b.rs']])
  const msg = overMessage(d.over, hits, 'core')
  for (const s of ['R2', 'a.rs:1', 'w.name == y', 'partner_id', '兩類入口']) assert.ok(msg.includes(s), s)
})

test('#2479 更新模式只減不加', () => {
  assert.deepEqual(shrinkRules({ R2: { 'a.rs': 3, 'gone.rs': 1 } }, { R2: { 'a.rs': 5, 'new.rs': 2 } }), { R2: { 'a.rs': 3 } })
  assert.deepEqual(shrinkRules({ R2: { 'a.rs': 3 } }, { R2: { 'a.rs': 1 } }), { R2: { 'a.rs': 1 } })
  assert.deepEqual(shrinkNotPartner([NP({ count: 2 }), NP({ text: '不見了的行' })], [H('R2', 'a.rs', 'p.name == WEZ')]), [NP()])
  assert.deepEqual(JSON.parse(serializeBlock('n', {})), { note: 'n', rules: {} })
  assert.deepEqual(JSON.parse(serializeNotPartner('n', [NP()])), { note: 'n', entries: [NP()] })
})

test('#2479 和 base 比：基準多一條、處數變大、非夥伴名多一條或處數變大都紅；變少不紅', () => {
  const base = { R2: { 'a.rs': 2 } }
  assert.equal(rulesGrowth(base, { R2: { 'a.rs': 2, 'b.rs': 1 } }).length, 1)
  assert.equal(rulesGrowth(base, { R2: { 'a.rs': 3 } }).length, 1)
  assert.equal(rulesGrowth(base, { R3: { 'a.rs': 1 } }).length, 1)
  assert.deepEqual(rulesGrowth(base, { R2: { 'a.rs': 1 } }), [])
  assert.equal(notPartnerGrowth([NP()], [NP(), NP({ text: '另一行程式' })]).length, 1)
  assert.equal(notPartnerGrowth([NP()], [NP({ count: 2 })]).length, 1)
  assert.equal(notPartnerGrowth([NP()], [NP({ text: '換了一行程式' })]).length, 1, '拿一條換另一條也算新增')
  assert.deepEqual(notPartnerGrowth([NP({ count: 2 })], [NP()]), [])
})

test('#2479 切點：#2660 那一支（20261130300000）不掃，版本號在它之後的才掃', () => {
  assert.equal(isScanned(`${MIGRATIONS}20261130300000_inbox_partner_id.sql`, entries.migrationCutoff), false)
  assert.equal(isScanned(`${MIGRATIONS}20261130300001_next.sql`, entries.migrationCutoff), true)
  assert.equal(isScanned(`${MIGRATIONS}20261201100000_later.sql`, entries.migrationCutoff), true)
})

test('#2479 pending：只有剛好等於登記的處數才算一致；別的檔、別的處數照紅；和 base 比只准減少、可併進基準', () => {
  const base = { R7: { 'a.ts': 3, 'b.ts': 3 } }
  const pending = [{ pr: 1, rule: 'R7', file: 'a.ts', count: 5, why: '假資料' }]
  const diff = now => diffRules(applyPending(base, now, pending), now)
  assert.deepEqual(diff(base), { over: [], under: [] }, '還沒合併：照基準')
  assert.deepEqual(diff({ R7: { 'a.ts': 5, 'b.ts': 3 } }), { over: [], under: [] }, '合併之後：照登記')
  assert.equal(diff({ R7: { 'a.ts': 6, 'b.ts': 3 } }).over.length, 1)
  assert.equal(diff({ R7: { 'a.ts': 4, 'b.ts': 3 } }).over.length, 1)
  assert.equal(diff({ R7: { 'a.ts': 3, 'b.ts': 5 } }).over.length, 1)
  assert.deepEqual(base, { R7: { 'a.ts': 3, 'b.ts': 3 } }, '不改原本的基準物件')
  assert.deepEqual(rulesGrowth(base, { R7: { 'a.ts': 5, 'b.ts': 3 } }, pending), [])
  assert.equal(rulesGrowth(base, { R7: { 'a.ts': 6, 'b.ts': 3 } }, pending).length, 1)
  assert.equal(rulesGrowth({}, { R7: { 'a.ts': 5 } }, pending).length, 1, 'base 基準沒有這一格就不放行')
  assert.equal(pendingGrowth(pending, [...pending, { ...pending[0], file: 'b.ts' }]).length, 1)
  assert.equal(pendingGrowth(pending, [{ ...pending[0], count: 9 }]).length, 1)
  assert.deepEqual(pendingGrowth(pending, []), [])
})

test('#2479 非夥伴名清單：只放行寫明的處數；超過的照算；用不到的、沒理由的紅', () => {
  const two = [H('R2', 'a.rs', 'p.name == WEZ'), H('R2', 'a.rs', 'p.name == WEZ'), H('R3', 'a.rs', 'p.name == WEZ')]
  assert.equal(applyNotPartner(two, [NP()]).rest.length, 2)
  assert.equal(applyNotPartner(two, [NP({ count: 3 })]).stale.length, 1)
  assert.equal(applyNotPartner(two, [NP({ file: 'z.rs' })]).stale.length, 1)
  assert.equal(checkNotPartner([NP({ reason: '' })]).length, 1)
  assert.equal(checkNotPartner([NP({ rule: 'R9' })]).length, 1)
  assert.equal(checkNotPartner([NP(), NP()]).length, 1)
  assert.equal(checkNotPartner([NP({ text: 'x' })]).length, 1)
})

test('#2479 入口名單：超過一個、檔不存在、切點不存在、第三類入口、登記缺欄位都紅', () => {
  const ok = { ...FAKE, kinds: { typed: 'a', address: 'b' }, calls: [] }
  const env = { fileExists: () => true }
  assert.deepEqual(checkEntries(ok, env), [])
  const n = e => checkEntries(e, env).length
  assert.equal(n({ ...ok, sql: { functions: ['relay.partner_resolve', 'relay.partner_resolve'] } }), 1)
  assert.equal(n({ ...ok, rust: { files: ['x/partner/resolve.rs'] } }), 1)
  assert.equal(n({ ...ok, migrationCutoff: 'nope.sql' }), 1)
  assert.equal(n({ ...ok, pending: [{ pr: 1, rule: 'R7', file: 'a', count: 2 }] }), 1, 'pending 沒寫理由')
  assert.equal(n({ ...ok, kinds: { typed: 'a', address: 'b', other: 'c' } }), 1)
  assert.equal(n({ ...ok, calls: [{ file: 'a', fn: 'resolve_typed', count: 1, kind: 'other', why: 'x' }] }), 1)
  const missing = { ...ok, js: { files: [...ALLOWED_ENTRIES['js.files']], functions: [] } }
  assert.equal(checkEntries(missing, { fileExists: () => false }).length, 1)
})

test('#2479 入口值寫死：允許的三個值過；別的檔、別的函式紅', () => {
  const ok = { ...FAKE, kinds: { typed: 'a', address: 'b' }, calls: [] }
  const env = { fileExists: () => true }
  const allowed = { ...ok, rust: { files: [`${SRC}/partner/resolve.rs`] }, js: { files: ['relay/asn/ui/lib/partner-id.mjs'], functions: ['resolveTyped'] }, sql: { functions: ['relay.partner_resolve'] } }
  assert.deepEqual(checkEntries(allowed, env), [])
  for (const bad of [{ rust: { files: [`${SRC}/bridge/core.rs`] } }, { js: { files: ['relay/asn/ui/lib/roster.mjs'], functions: [] } }, { sql: { functions: ['public.asn_relay_send'] } }]) {
    assert.equal(checkEntries({ ...allowed, ...bad }, env).length, 1, JSON.stringify(bad))
  }
})

test('#2479 和 base 比入口名單：base 已有的值拿掉或換掉、呼叫類別改掉都紅；新增登記不紅', () => {
  const call = { file: 'a.rs', fn: 'resolve_typed', count: 1, kind: 'typed', why: '假資料' }
  const base = { rust: { files: ['r.rs'] }, js: { files: [], functions: ['resolveTyped'] }, sql: { functions: [] }, calls: [call] }
  assert.deepEqual(entriesChanges(base, base), [])
  assert.deepEqual(entriesChanges(base, { ...base, sql: { functions: ['relay.partner_resolve'] }, calls: [call, { ...call, file: 'b.rs' }] }), [])
  assert.equal(entriesChanges(base, { ...base, rust: { files: ['other.rs'] } }).length, 1)
  assert.equal(entriesChanges(base, { ...base, js: { files: [], functions: ['other'] } }).length, 1)
  assert.equal(entriesChanges(base, { ...base, calls: [{ ...call, kind: 'address' }] }).length, 1)
})

test('#2479 R8：測試裡的呼叫免登記', () => {
  const calls = [{ fn: 'resolve_typed', file: 'a.rs', block: 'tests', line: 1 }]
  assert.deepEqual(diffCalls([], calls), [])
  assert.equal(diffCalls([], [{ ...calls[0], block: 'core' }]).length, 1)
  const text = 'fn a(){}\n#[cfg(test)]\nmod tests {\n  fn t(d: &D){ d.resolve_typed(x); }\n}\n'
  assert.deepEqual(diffCalls([], scanSources([{ file: `${SRC}/bridge/x.rs`, text }], FAKE).calls), [])
})

// ── 詞表與各規則的寫法 ──
test('#2479 R2：eq_ignore_ascii_case、equals、target、*_name、*_agent、agentName、nick', () => {
  for (const line of ['w.name.eq_ignore_ascii_case(x)', 'x.eq_ignore_ascii_case(&p.target)', 'p.target == me', 'a.exclude_name == x', 'x != m.from_agent']) assert.equal(rs('R2', `fn a(){ if ${line} {} }`), 1, line)
  for (const line of ['f.nick === x', 'x === d.agentName', 'name.equals(x)', 'r.to_agent === y']) assert.equal(js('R2', `const k = ${line}`), 1, line)
  assert.equal(rs('R2', 'fn a(){ if w.name.eq_ignore_ascii_case(&other.name) {} }'), 1, '一個比對算一次')
  for (const line of ['hex.eq_ignore_ascii_case(expected)', 'p.target.len() == 1', 'a.name.eq_ignore_ascii_case("a.exe")']) assert.equal(rs('R2', `fn a(){ if ${line} {} }`), 0, line)
})

test('#2479 R2 寫死排除：全域 window、錯誤類別名、目錄項目名', () => {
  for (const line of ['e.source === window', 'window.parent !== window', 'x === window.name', "e?.name !== 'AbortError'", "'NotFoundError' === err.name",
    "e.isDirectory() ? (e.name === 'vendor' ? [] : [e]) : []", "fs.readdirSync(d).filter(x => x.name === 'a')"]) assert.equal(js('R2', `const k = ${line}`), 0, line)
  for (const line of ['p.window === w', 'w === row.window', "x.name === 'Error1'", 'e.isDirectory() && w.name === n']) assert.equal(js('R2', `const k = ${line}`), 1, line)
  assert.equal(rs('R2', 'fn a(){ if window == w {} }'), 1, '電腦版的 window 是夥伴的欄位，照抓')
  assert.equal(rs('R2', 'fn a(){ if p.file_name() == Some(name) || x.name == e.file_name() {} }'), 0)
})

test('#2479 R5：詞表同 R2；impl Into<String>、Arc<str> 也算；file_name 不算', () => {
  const t = "fn a(to_agent: &str, from_agent: String, exclude_name: Option<&str>) {}\nfn b(agentName: impl Into<String>, nick: Arc<str>, target: std::sync::Arc<str>, window: Option<Arc<str>>) {}"
  assert.equal(rs('R5', t), 7)
  assert.equal(rs('R5', 'fn c(file_name: impl Into<String>, path: Arc<str>, label: &str) {}'), 0)
  assert.equal(count('R5', 'relay/asn/src-tauri/gen/android/app/src/main/java/X.kt', 'fun f(toName: Int, to_agent: String, nick: String) {}'), 2)
})

test('#2479 R6：「節點/名字」組鍵抓得到；沒有節點或沒有名字的不算；同一個樣板算一次', () => {
  for (const line of ['`${node}/${agent ?? \'\'}`', '`${ctx.selfNode}/${row.name}`', '`pending:${node}/${name}`', '`${m.from_node}/${m.from_agent}`', '`${f.node}/${f.nick}`', '`n:${node}/${agent}`']) assert.equal(js('R6', `const k = ${line}`), 1, line)
  for (const line of ['`${node}/${engine}`', '`${dir}/${e.name}`', '`${node}/${partnerId}`']) assert.equal(js('R6', `const k = ${line}`), 0, line)
})

test('#2479 R7：新增的參數名、lower(name) =、.eq 名字欄位', () => {
  const sql = 'select 1 where lower(name) = lower(x) and lower(r.current_name) = y; -- p_target\nselect p_window, p_to_agent, p_from_agent, p_new_name, p_target;'
  assert.equal(count('R7', 'supabase/migrations/20990102000000_new.sql', sql), 7)
  const edge = '.eq(\'current_name\', n).eq("to_agent", a); rpc("x", { p_target: t, p_window: w }); .eq("node", n)'
  assert.equal(count('R7', 'supabase/functions/relay/index.ts', edge), 4)
  assert.equal(count('R7', 'supabase/migrations/20990102000000_new.sql', 'select p_node, p_window_id, lower(node) = 1, nickname = 2'), 0)
})

// ── 舊版本號的新 migration、放行清單、搬檔、推 main ──
const CUT = '20990101000000'
const OLD = `${MIGRATIONS}20990100000000_old_version.sql`

test('#2479 版本號在切點以內、base 上沒有的 migration 一樣掃；base 上有的、#2660 那支、拿不到 base 時不掃', () => {
  const onBase = new Set([`${MIGRATIONS}20200101000000_a.sql`])
  assert.equal(isScanned(OLD, CUT, onBase), true)
  assert.equal(isScanned(`${MIGRATIONS}20200101000000_a.sql`, CUT, onBase), false)
  assert.equal(isScanned(EXEMPT_OLD_MIGRATION, entries.migrationCutoff, onBase), false)
  assert.equal(isScanned(OLD, CUT, null), false)
  assert.equal(scanSources([{ file: OLD, text: 'select p_name;' }], FAKE, { baseMigrations: onBase }).hits.length, 1)
})

const sqlFn = (name, params, body) => `create or replace function ${name}(${params}) returns void language sql as $$ ${body} $$;\n`
const FN = 'relay.partner_x'
const NEW = `${MIGRATIONS}20990102000000_new.sql`
const PREV = { file: `${MIGRATIONS}20980101000000_first.sql`, text: sqlFn(FN, 'p_node text, p_name text', 'select 1 where lower(name) = lower(p_name)') }
const ENTRY = { file: NEW, fn: FN, count: 2, reason: '假資料', task: 'E2' }
// next 是新 migration 的內容；回傳 { errors, rest }
const allow = (next, { entry = ENTRY, older = [PREV], extra = [], baseline = {}, file = NEW } = {}) => {
  const sources = [{ file, text: next }]
  const { hits } = scanSources(sources, FAKE, { baseMigrations: new Set() })
  return applyAllowances([entry, ...extra], hits, { migrations: [...older, ...(file === NEW ? sources : [])], sources, cutoff: CUT, baseline })
}
const SAME = sqlFn(FN, 'p_node text, p_name text', 'select p_name')

test('#2479 重定義放行：條件都符合時，命中不計、沒有錯誤', () => {
  assert.deepEqual(allow(SAME), { errors: [], rest: [] })
})

test('#2479 重定義放行：每個條件各自不符合時紅，而且命中照算', () => {
  const rejected = (word, next, options) => {
    const { errors, rest } = allow(next, options)
    assert.ok(errors.some(e => e.includes(word)), `${word}：${errors.join('；')}`)
    assert.ok(rest.length > 0, word)
  }
  rejected('要相等', SAME, { entry: { ...ENTRY, count: 1 } })
  rejected('之外', `${SAME}select p_name;`, { entry: { ...ENTRY, count: 3 } })
  rejected('更早的 migration 沒有', SAME, { older: [] })
  rejected('不在舊簽名', sqlFn(FN, 'p_node text, p_agent text', 'select 1'), { entry: { ...ENTRY, count: 1 } })
  rejected('超過前一版', sqlFn(FN, 'p_node text, p_name text', 'select p_name, p_name, p_name'), { entry: { ...ENTRY, count: 4 } })
  rejected('沒有定義', sqlFn('relay.other', 'p_name text', 'select 1'), { entry: { ...ENTRY, count: 1 } })
  rejected('一個檔只能有一條', SAME, { entry: ENTRY, extra: [ENTRY], older: [] })
  rejected('理由', SAME, { entry: { ...ENTRY, reason: '' } })
  rejected('移除任務', SAME, { entry: { ...ENTRY, task: '' } })
  rejected('大於切點', SAME, { entry: { ...ENTRY, file: OLD }, file: OLD, older: [PREV, { file: OLD, text: SAME }] })
})

test('#2479 重定義放行：前一版取版本號最接近的那一支', () => {
  const later = { file: `${MIGRATIONS}20980601000000_second.sql`, text: sqlFn(FN, 'p_node text', 'select 1') }
  assert.ok(allow(SAME, { older: [later, PREV] }).errors.some(e => e.includes('不在舊簽名')))
  assert.deepEqual(definitionOf(PREV.text, FN).params, ['p_name'])
  assert.deepEqual(definitionOf(sqlFn(FN, 'in p_to_agent text, p_n numeric(10,2) default 0, text', 'select 1'), FN).params, ['p_to_agent'])
})

const EDGE = 'supabase/functions/_shared/x.ts'
const CALL = 'await call(deps, "partner_x", { p_node: n, p_name: a });\n'
const edgeEntry = { ...ENTRY, file: EDGE, count: 1 }
const edge = (text, options = {}) => allow(text, { file: EDGE, entry: edgeEntry, ...options })

test('#2479 呼叫放行（Edge、SQL 測試）：多出來的命中在呼叫既有函式的範圍裡才放行', () => {
  assert.deepEqual(edge(CALL), { errors: [], rest: [] })
  const kept = edge(`rpc("y", { p_agent: a });\n${CALL}`, { baseline: { supabase: { rules: { R7: { [EDGE]: 1 } } } } })
  assert.deepEqual([kept.errors, kept.rest.map(h => h.line)], [[], [1]])
  assert.ok(edge('rpc("y", { p_name: a });').errors.some(e => e.includes('不足')), '呼叫別的函式')
  assert.ok(edge(`${CALL}rpc("y", { p_name: a });`).errors.some(e => e.includes('要相等')), '處數不相等')
  assert.ok(edge(CALL, { older: [] }).errors.some(e => e.includes('不是既有的函式')))
  assert.ok(edge(CALL, { older: [{ ...PREV, file: NEW }] }).errors.some(e => e.includes('不是既有的函式')), '切點之後才定義的不算既有')
  assert.ok(edge(CALL, { entry: { ...edgeEntry, file: 'relay/asn/ui/lib/x.mjs' } }).errors.some(e => e.includes('只能是')))
})

test('#2479 呼叫範圍：rpc 與 call 的名字引數、字串裡的 SQL 呼叫；清單裡的名字字串不算呼叫', () => {
  const covers = (code, at) => callRanges(code, FN).some(([a, b]) => code.indexOf(at) > a && code.indexOf(at) < b)
  assert.ok(covers('db.rpc("partner_x", { p_name: a })', 'p_name'))
  assert.ok(covers('q(`select relay.partner_x(p_name => 1)`)', 'p_name'))
  assert.ok(covers('call(deps, "partner_x", { note: ")", p_name: a })', 'p_name'))
  assert.ok(!covers('serve(() => { const f = "partner_x"; rpc("y", { p_name: a }) })', 'p_name'))
})

test('#2479 搬檔、拆檔：來源減少量夠、新增行在 base 來源檔找得到才放行', () => {
  const hit = (file, text, block = 'core') => ({ rule: 'R2', file, text, block, line: 1 })
  const blocks = counts => ({ core: { rules: { R2: counts } } })
  const baseHits = f => (f === 'a.rs' ? [hit('a.rs', 'x.name == 1'), hit('a.rs', 'y.name == 2')] : [])
  const run = ({ head, headHits, moves = [{ from: 'a.rs', to: 'b.rs' }, { from: 'a.rs', to: 'c.rs' }] }) => {
    const rows = grownRows({ R2: { 'a.rs': 2 } }, { R2: head }).map(r => ({ ...r, block: 'core' }))
    return excuseMoves(rows, moves, { baseBlocks: blocks({ 'a.rs': 2 }), headBlocks: blocks(head), headHits, baseHits }).map(r => r.file)
  }
  const split = [hit('b.rs', 'x.name == 1'), hit('c.rs', 'y.name == 2')]
  assert.deepEqual(run({ head: { 'b.rs': 1, 'c.rs': 1 }, headHits: split }), [])
  assert.deepEqual(run({ head: { 'b.rs': 1, 'c.rs': 1 }, headHits: split, moves: [] }), ['b.rs', 'c.rs'], '沒登記')
  assert.deepEqual(run({ head: { 'a.rs': 1, 'b.rs': 1, 'c.rs': 1 }, headHits: [...split, hit('a.rs', 'y.name == 2')] }), ['c.rs'], '減少量不夠分')
  assert.deepEqual(run({ head: { 'b.rs': 1 }, headHits: [hit('b.rs', 'z.name == 3')] }), ['b.rs'], '來源沒有這一行')
  assert.deepEqual(run({ head: { 'b.rs': 2 }, headHits: [hit('b.rs', 'x.name == 1'), hit('b.rs', 'x.name == 1')] }), ['b.rs'], '一行只能用一次')
  const toProd = excuseMoves([{ block: 'core', rule: 'R2', file: 'b.rs', base: 0, now: 1 }], [{ from: 't.rs', to: 'b.rs' }],
    { baseBlocks: { tests: { rules: { R2: { 't.rs': 1 } } } }, headBlocks: {}, headHits: [hit('b.rs', 'x.name == 1')], baseHits: f => (f === 't.rs' ? [hit('t.rs', 'x.name == 1', 'tests')] : []) })
  assert.equal(toProd.length, 1, '測試區的減少量不能給正式程式用')
  assert.equal(checkMoves([{ from: 'a', to: 'b', reason: '拆檔' }]).length, 0)
  assert.equal(checkMoves([{ from: 'a', to: 'a', reason: '拆檔' }, { from: 'a', to: 'b' }]).length, 2)
})

test('#2479 推 main「少了」只警告；PR、本機、手動觸發照紅', () => {
  const push = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', ASN_HINT_BASE: '' }
  assert.equal(isMainPush(push), true)
  for (const env of [{}, { ...push, ASN_HINT_BASE: 'abc' }, { ...push, GITHUB_EVENT_NAME: 'pull_request' }, { ...push, GITHUB_EVENT_NAME: 'workflow_dispatch' }, { ...push, GITHUB_REF: 'refs/heads/x' }]) {
    assert.equal(isMainPush(env), false, JSON.stringify(env))
  }
  assert.deepEqual(lagging(['少一處'], true), { fail: [], warn: ['少一處'] })
  assert.deepEqual(lagging(['少一處'], false), { fail: ['少一處'], warn: [] })
})
