import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  checkRegistry, compare, confColumns, DOC, HEADER, LAUNCH, main, noteFor, OPTION, parseRegistry, patrol, report,
  RUST_DOCS, RUST_TABLE, rustDocFlags, scanFlags, SKIP_HEADER, tenantFeatures,
} from '../../../ci/flag-registry.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = file => { const p = path.join(ROOT, file); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') : null }
const doc = read(DOC)
const registry = parseRegistry(doc)
const found = scanFlags(ROOT)

const FIXTURE = {
  'supabase/functions/_shared/a.ts': 'export const NEW_ENV = "NEW_SECRET";\nexport const on = (env) => env("NEW_EDGE") === "1" || Deno.env.get("NEW_DENO");\nconst HARD_EDGE: boolean = false;\n',
  'supabase/functions/_shared/b.ts': 'export const LEVEL_MAX = "view";\n',
  'supabase/functions/_shared/a_test.ts': 'env("ONLY_IN_TEST")\n',
  'cloudflare/w/worker.js': "const on = env => env.ASN_NEW_WORKER === '1'\n",
  'plugins/cloud-agent/node/lib.mjs': "export const cfg = { link: env('NEW_AGENT') === '1' }\n",
  'plugins/muse/poll.py': 'ON = os.environ.get("ASN_NEW_PY") == "1"\n',
  '.github/workflows/x.yml': "jobs:\n  a:\n    if: vars.ASN_NEW_VAR == 'on'\n",
  'app/ui/lib/core/flags.mjs': 'export const NEW_UI = false\nexport const OPEN_UI = true\n  const LOCAL_ONE = false\n',
  'app/src-tauri/src/a.rs': 'pub(crate) const NEW_RUST: bool = false;\n',
  'supabase/migrations/1_a.sql': "create function relay.new_on(p uuid) returns boolean language sql as $$ select t.features -> 'new_flag' = 'true'::jsonb from relay.tenants t $$;\ncreate table relay.x_conf (id boolean primary key default true, new_conf boolean not null default false);\n",
  [RUST_TABLE]: 'pub static FLAGS: &[Flag] = &[\n    prod("ASN_NEW_RUST_ENV", None, "關（設 1 開）", "用途", &["bridge/core.rs"], Pin::Value("false")).typed(Typed::Exact1),\n    prod("ASN_OPEN_ENV", None, "開（設 0 關）", "用途", &["bridge/core.rs"], NO_FN),\n];\n',
  [RUST_DOCS]: "    pub struct NamesDoc {\n        pub new_field: bool,\n        pub quiet_off: bool,\n        pub open_field: bool,\n    }\n\n    impl Default for NamesDoc {\n        fn default() -> Self {\n            NamesDoc { new_field: false, quiet_off: false, open_field: true }\n        }\n    }\n\n    impl Doc for NamesDoc {\n        const NAME: &'static str = \"settings\";\n    }\n",
}
const HOME = {
  NEW_SECRET: 'supabase/functions/_shared/a.ts', NEW_EDGE: 'supabase/functions/_shared/a.ts', NEW_DENO: 'supabase/functions/_shared/a.ts', HARD_EDGE: 'supabase/functions/_shared/a.ts',
  ASN_NEW_WORKER: 'cloudflare/w/worker.js', ASN_NEW_AGENT: 'plugins/cloud-agent/node/lib.mjs', ASN_NEW_PY: 'plugins/muse/poll.py', ASN_NEW_VAR: '.github/workflows/x.yml',
  NEW_UI: 'app/ui/lib/core/flags.mjs', NEW_RUST: 'app/src-tauri/src/a.rs', new_flag: 'supabase/migrations/1_a.sql', 'x_conf.new_conf': 'supabase/migrations/1_a.sql',
  ASN_NEW_RUST_ENV: 'app/src-tauri/src/bridge/core.rs', 'settings.new_field': RUST_DOCS,
}
const NEW_NAMES = Object.keys(HOME)
const tables = (rows, skip = []) => [
  `| ${HEADER.join(' | ')} |`, `|${'---|'.repeat(HEADER.length)}`, ...rows, '',
  `| ${SKIP_HEADER.join(' | ')} |`, `|${'---|'.repeat(SKIP_HEADER.length)}`, ...skip, '',
].join('\n')
const rowOf = name => `| \`${name}\` | 上線 | 關 | \`${HOME[name]}\` | #7 | 拿掉它 |`
const ANCHOR_ROW = '| `LEVEL_MAX` | 上線 | 只看 | 《supabase/functions/_shared/b.ts＃LEVEL_MAX = "view"》 | #8 | 改回來 |'
const FULL = tables([...NEW_NAMES.map(rowOf), ANCHOR_ROW])

function repoWith(files) {
  const dir = tmpDir('asn-flags-')
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  return dir
}
const check = (files, md) => checkRegistry(repoWith({ ...files, [DOC]: md }))

test('#6873 主線：預設關的開關都登記了，登記的都還在程式裡', () => {
  const problems = checkRegistry(ROOT)
  assert.equal(problems.length, 0, `\n${problems.join('\n')}`)
})

test('#6873 掃描沒有落空：主線上這幾種一定有東西的讀法都掃得到', () => {
  const surfaces = new Set([...found.values()].flatMap(h => [...h.surfaces]))
  for (const s of ['後台環境變數', '前置 Worker', '雲端代理', '工作流程變數', '帳號旗標', '電腦版環境變數', '電腦版設定檔']) assert.ok(surfaces.has(s), `${s} 一個都沒掃到，是不是搬家了？`)
})

test('#6873 還原驗證：主線的登記表拿掉任何一列都會紅，並點名那個開關', () => {
  const rows = registry.rows.filter(r => !r.anchors.length)
  assert.ok(rows.length > 0)
  for (const row of rows) {
    const md = doc.split('\n').filter((_, i) => i !== row.line - 1).join('\n')
    assert.ok(compare(found, parseRegistry(md), read).some(p => p.startsWith(`\`${row.name}\``) && p.includes('沒登記')), `拿掉 ${row.name} 沒有紅`)
  }
})

test('#6873 加了預設關的開關沒登記會紅：每一種讀法各一個，測試檔與預設開的不算', () => {
  assert.deepEqual([...scanFlags(repoWith(FIXTURE)).keys()].sort(), [...NEW_NAMES].sort())
  assert.deepEqual(check(FIXTURE, FULL), [])
  const problems = check(FIXTURE, tables([]))
  for (const name of NEW_NAMES) assert.ok(problems.some(p => p.startsWith(`\`${name}\``) && p.includes('沒登記')), `${name} 沒登記卻沒有紅`)
  assert.equal(problems.length, NEW_NAMES.length)
})

test('#6873 登記了但程式已經沒有、或已經改成預設開，會紅', () => {
  const changed = (file, from, to) => {
    assert.ok(FIXTURE[file].includes(from), `${file} 沒有 ${from}`)
    return check({ ...FIXTURE, [file]: FIXTURE[file].replace(from, to) }, FULL)
  }
  const only = (problems, name) => assert.ok(problems.length === 1 && problems[0].includes(`\`${name}\``), problems.join('\n') || `${name} 沒有紅`)
  only(changed('cloudflare/w/worker.js', "env.ASN_NEW_WORKER === '1'", 'true'), 'ASN_NEW_WORKER')
  only(changed('app/ui/lib/core/flags.mjs', 'NEW_UI = false', 'NEW_UI = true'), 'NEW_UI')
  only(changed('app/src-tauri/src/a.rs', '= false', '= true'), 'NEW_RUST')
  only(changed(RUST_TABLE, '"關（設 1 開）", "用途", &["bridge/core.rs"], Pin::Value("false")).typed(Typed::Exact1)', '"開（設 0 關）", "用途", &["bridge/core.rs"], Pin::Value("true")).typed(Typed::DefaultOn)'), 'ASN_NEW_RUST_ENV')
  only(changed(RUST_DOCS, 'new_field: false', 'new_field: true'), 'settings.new_field')
  only(changed('supabase/functions/_shared/b.ts', '"view"', '"do"'), 'LEVEL_MAX')
  assert.deepEqual(check(FIXTURE, tables([...NEW_NAMES.map(rowOf), ANCHOR_ROW], ['| `gone_a` `gone_b` | 數值 |'])).length, 2)
})

test('#6873 登記表寫壞了會紅：種類、單號、原因、位置、重複、少一格', () => {
  const swap = (from, to) => { const md = FULL.replace(from, to); assert.notEqual(md, FULL, `找不到 ${from}`); return check(FIXTURE, md) }
  const row = rowOf('NEW_UI')
  assert.ok(swap(row, row.replace('上線', '之後')).some(p => p.includes('種類')))
  assert.ok(swap(row, row.replace('上線', '設定')).some(p => p.includes('種類')), '寫「設定」卻沒寫不適用的原因')
  assert.ok(swap(row, row.replace('上線', '設定').replace('#7', '不適用：')).some(p => p.includes('種類')), '不適用後面要有原因')
  assert.deepEqual(swap(row, row.replace('上線', '設定').replace('#7', '不適用：部署時設')), [])
  assert.ok(swap(row, row.replace('#7', '還沒定')).some(p => p.includes('種類')), '「上線」沒有單號')
  assert.ok(swap(row, row.replace(HOME.NEW_UI, HOME.NEW_RUST)).some(p => p.includes('沒有讀它')))
  assert.ok(swap(row, `${row}\n${row}`).some(p => p.includes('重複')))
  assert.ok(swap(row, row.replace(' 拿掉它 |', '')).some(p => p.includes('不准空格子')))
  assert.ok(check(FIXTURE, '').some(p => p.includes('找不到表頭')))
})

test('#6873 帳號旗標只看還活著的函式：後來改寫掉或刪掉的不算', () => {
  const fn = (name, key) => `create or replace function relay.${name}(p uuid) returns boolean language sql as $$ select t.features -> '${key}' = 'true'::jsonb from relay.tenants t $$;\n`
  const names = files => tenantFeatures(files).map(f => f.name)
  assert.deepEqual(names([{ file: '1.sql', text: fn('a_on', 'old_key') }, { file: '2.sql', text: fn('a_on', 'new_key') }]), ['new_key'])
  assert.deepEqual(tenantFeatures([{ file: '1.sql', text: fn('a_on', 'key') }, { file: '2.sql', text: fn('a_on', 'key') }]).map(f => f.file), ['1.sql', '2.sql'], '函式後來重新定義，登記原本那支 migration 照樣算數')
  assert.deepEqual(names([{ file: '1.sql', text: fn('a_on', 'old_key') }, { file: '2.sql', text: 'drop function if exists relay.a_on(uuid);' }]), [])
  assert.deepEqual(names([{ file: '1.sql', text: `-- features -> 'in_comment'\n${fn('b_on', 'b_key')}` }]), ['b_key'])
})

test('#6873 後台設定表：預設改成 true 或欄位拿掉就不算', () => {
  const base = { file: '1.sql', text: 'alter table relay.x_conf add column if not exists skip_it boolean not null default false;' }
  const names = text => confColumns([base, { file: '2.sql', text }]).map(f => f.name)
  assert.deepEqual(names(''), ['x_conf.skip_it'])
  assert.deepEqual(names('alter table relay.x_conf alter column skip_it set default true;'), [])
  assert.deepEqual(names('alter table relay.x_conf drop column if exists skip_it;'), [])
})

test('#6873 電腦版設定檔：真的型別檔加一個欄位掃得到，「_off」結尾的不算', () => {
  const text = read(RUST_DOCS)
  const names = src => rustDocFlags(src).map(f => f.name)
  assert.ok(!names(text).some(n => n.endsWith('_off')))
  const added = text.replace('pub struct NamesDoc {', 'pub struct NamesDoc {\n        pub link_probe: bool,')
  assert.deepEqual(names(added).filter(n => !names(text).includes(n)), ['settings.link_probe'])
})

const launchRow = (name, issue, line = 1) => ({ name, issue, line, kind: LAUNCH })
const issues = map => url => {
  const m = url.match(/issues\/(\d+)(\/comments)?/)
  return m[2] ? map[m[1]]?.comments ?? [] : map[m[1]]?.issue ?? null
}

test('#6873 每天的檢查：單關了、單號是 PR、單號不存在才列；開著的與「設定」不查', () => {
  const asked = []
  const api = url => { asked.push(url); return issues({ 1: { issue: { state: 'open' } }, 2: { issue: { state: 'closed' } }, 3: { issue: { state: 'open', pull_request: {} } } })(url) }
  const rows = [launchRow('A', 1), launchRow('B', 2), launchRow('C', 3), launchRow('D', 4), { name: 'E', kind: OPTION, issue: 0 }]
  const stale = patrol({ rows, api, say: null })
  assert.deepEqual(stale.map(s => s.row.name), ['B', 'C', 'D'])
  assert.equal(asked.length, 4)
  assert.match(report(stale, 4), /查了 4 個.*有問題的 3 個/)
  assert.match(report(stale, 4), /`B`：#2 已經關了/)
})

test('#6873 每天的檢查：只在關掉的單留言，同一組開關只留一次', () => {
  const said = []
  const say = (n, body) => said.push([n, body])
  const rows = [launchRow('A', 2), launchRow('B', 2), launchRow('C', 4)]
  patrol({ rows, api: issues({ 2: { issue: { state: 'closed' } } }), say })
  assert.deepEqual(said, [[2, noteFor(['A', 'B'])]])
  patrol({ rows, api: issues({ 2: { issue: { state: 'closed' }, comments: [{ body: `${noteFor(['A', 'B'])}\n` }] } }), say })
  assert.equal(said.length, 1)
})

test('#6873 平常的檢查不連網；連不上 GitHub 時照實說沒查到，不當成通過也不當成開關有問題', () => {
  const lines = []
  const log = s => lines.push(s)
  const dir = repoWith({ ...FIXTURE, [DOC]: FULL })
  const boom = () => { throw new Error('connect ECONNREFUSED') }
  assert.equal(main([], { api: boom, say: boom, dir, log }), 0)
  assert.match(lines.at(-1), /沒查單號狀態/)
  assert.equal(main(['--issues'], { api: boom, say: boom, dir, log }), 3)
  assert.match(lines.at(-1), /連不上 GitHub/)
  assert.equal(main(['--issues'], { api: () => ({ state: 'open' }), say: boom, dir, log }), 0)
  assert.equal(main(['--issues'], { api: () => ({ state: 'closed' }), say: boom, dir, log }), 1)
})

test('#6873 查單號狀態只在每天的排程：一般 PR 的流程不准帶 --issues', () => {
  const dir = path.join(ROOT, '.github/workflows')
  const users = fs.readdirSync(dir).filter(f => /flag-registry\.mjs/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
  assert.deepEqual(users, ['asn-flag-registry-daily.yml'])
  const lines = fs.readFileSync(path.join(dir, users[0]), 'utf8').split('\n').map(l => l.trim())
  assert.ok(lines.includes('schedule:') && !lines.some(l => /^(pull_request|push)\b/.test(l)))
  const at = lines.indexOf('text="$(node ci/flag-registry.mjs --issues --comment)"')
  assert.ok(lines.indexOf('set +e') >= 0 && lines.indexOf('set +e') < at)
  assert.equal(lines[at + 1], 'code=$?')
  assert.equal(lines.at(-1) || lines.at(-2), 'exit "$code"')
})
