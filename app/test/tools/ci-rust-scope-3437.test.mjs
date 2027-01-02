import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { RUST_READS, RUST_SKIP, pushScope, rustScopeOf } from '../../../ci/scope.mjs'
import { loadWorkflow } from '../helpers/workflow-model.mjs'
import { BASH, runScopeStep } from '../helpers/workflow-pr-gate.mjs'

const repo = new URL('../../../', import.meta.url)
const read = f => fs.readFileSync(new URL(f, repo), 'utf8').replace(/\r\n/g, '\n')
const isFile = f => fs.statSync(new URL(f, repo), { throwIfNoEntry: false })?.isFile() ?? false

const RUN = [
  'app/src-tauri/src/bridge/core.rs',
  'app/src-tauri/Cargo.lock',
  'app/src-tauri/tauri.conf.json',
  'app/src-tauri/tests/fixtures/term-screens/a.txt',
  'app/package.json',
  'app/package-lock.json',
  'app/CHANGELOG.md',
  'app/ui/new-entry.mjs',
  'app/unknown/x.bin',
  'app/test/helpers.mjs',
  'app/test/new-kind/x.json',
  'shared/test-vectors/model-id.json',
  'shared/backend-config.mjs',
  'supabase/test/fixtures/quota-merge-cases-local.json',
  'release/prep.mjs',
  'build/lib/root.mjs',
  'ci/scope.mjs',
  'ci/rust-dead-code.mjs',
  'ci/headless-test-skip.txt',
  'plugins/pi/inbox.mjs',
  'service/a.sh',
  '.github/workflows/asn-linux-build.yml',
  'unknown-top/x.mjs',
]

const SKIP = [
  'docs/開發紀律.md',
  'README.md',
  '.github/workflows/asn-node-tests.yml',
  'app/ui/lib/chat/chat-note.mjs',
  'app/ui/pages/list/list.html',
  'app/ui/parts/roster-row.mjs',
  'app/ui/themes/base/base.css',
  'app/test/ui/mobile-speak.test.mjs',
  'app/test/tools/ci-scope-3398.test.mjs',
  'app/test/rust/acct-remote.test.mjs',
  'app/test/smoke/x.mjs',
  'app/test/golden/css-orphans-baseline.json',
  'app/test/outlet-copies-baseline.json',
  'app/test/name-key-baseline/ui.json',
  'site_official/public/index.html',
  'site_webapp/deploy.mjs',
  'supabase/functions/relay/index.ts',
  'supabase/migrations/20261216070000_site_record_key.sql',
  'supabase/test/acct_roster_sql.test.mjs',
]

test('#3437 Rust 檢查範圍表：命中就跑、查證過用不到才略過、表外與空清單預設跑', () => {
  for (const f of [...RUN, ...RUST_READS]) assert.equal(rustScopeOf([f]).rust, true, f)
  for (const f of SKIP) assert.equal(rustScopeOf([f]).rust, false, f)
  assert.equal(rustScopeOf([]).rust, true, '空清單預設跑')
  assert.equal(rustScopeOf(['', ' ']).rust, true, '只有空白預設跑')
  assert.deepEqual(rustScopeOf([...SKIP, 'app/src-tauri/build.rs']).hits, ['app/src-tauri/build.rs'])
  const cli = input => spawnSync(process.execPath, ['ci/scope.mjs', '--rust'], { cwd: repo, input, encoding: 'utf8' }).stdout
  assert.equal(cli('app/test/ui/a.test.mjs\n'), 'rust=false\n')
  assert.equal(cli('app/test/ui/a.test.mjs\nshared/a.json\n'), 'rust=true\n')
  assert.equal(cli(''), 'rust=true\n')
})

test('#3437 Rust 讀的檔案清單沒有過期：每一支都還在、真的靠清單才會跑，而且推主線的路徑也有它', () => {
  const linux = read('.github/workflows/asn-linux-build.yml')
  for (const f of RUST_READS) {
    assert.ok(isFile(f), `${f}：檔案不在了，從 ci/scope.mjs 的 RUST_READS 刪掉或改成新位置`)
    assert.ok(RUST_SKIP.some(re => re.test(f)), `${f}：不在略過範圍，不用列進 RUST_READS`)
    assert.equal(pushScope(linux, [f]).run, true, `${f}：asn-linux-build.yml 推主線的路徑沒有它，只改它時 Rust 測試不會跑`)
  }
})

const rustFiles = () => {
  const out = []
  const walk = d => { for (const e of fs.readdirSync(new URL(d, repo), { withFileTypes: true })) { const p = `${d}${e.name}`; if (e.isDirectory()) { if (!['target', 'gen'].includes(e.name)) walk(`${p}/`) } else if (e.name.endsWith('.rs')) out.push(p) } }
  walk('app/src-tauri/')
  return out
}

const PIECED = {
  'app/src-tauri/src/ads.rs': [],
  'app/src-tauri/src/vendors/gemini/agy_install.rs': [],
  'app/src-tauri/src/askpass/tests.rs': ['app/ui'],
  'app/src-tauri/src/bridge/compact/tests_rounds.rs': [],
  'app/src-tauri/src/bridge/tests/sys_alert_it.rs': [],
  'app/src-tauri/src/relay/group_cards_5961_tests.rs': ['supabase/functions/_shared'],
}

const HOME = 'app/src-tauri'
const outside = target => !target.startsWith('..') && !target.startsWith('.git/') && !`${target}/`.startsWith(`${HOME}/`)
const isDir = f => fs.statSync(new URL(f === '.' ? '' : f, repo), { throwIfNoEntry: false })?.isDirectory() ?? false

const outsideReads = (src, file, bases = []) => {
  const literals = [...src.matchAll(/"([^"\\:%\n]+)"/g)].map(m => m[1])
  const chains = [...src.matchAll(/(?:Path::new|PathBuf::from)?(?:\(\s*"[^"\n]*"\s*\))?(?:(?:;\s*\w+)?\s*\.(?:join|push)\(\s*"[^"\n]*"\s*\))+/g)].map(m => [...m[0].matchAll(/"([^"\n]*)"/g)].map(p => p[1]).join('/'))
  const files = new Set(), dirs = new Set()
  for (const text of [...literals, ...chains]) {
    const bare = text.replace(/^(\{[^}]*\})?\/*/, '').replace(/\{.*$/, '')
    if (!bare || /[:%\\{}\s]/.test(bare) || Buffer.byteLength(bare) > 250) continue
    for (const base of [path.posix.dirname(file), HOME, 'app', '', ...bases]) {
      const target = path.posix.normalize(path.posix.join(base, bare))
      if (outside(target) && (target.includes('/') || bare.includes('..')) && isFile(target)) files.add(target)
    }
    const up = path.posix.normalize(path.posix.join(HOME, bare)).replace(/(?<=.)\/$/, '')
    if (bare.includes('..') && outside(up) && isDir(up)) dirs.add(up)
  }
  const climbs = /CARGO_MANIFEST_DIR[^;]{0,120}\.(parent|ancestors)\(\)/.test(src)
  return { files: [...files], pieced: climbs || (dirs.size > 0 && /CARGO_MANIFEST_DIR|manifest\w*\(\)/.test(src)) }
}

test('#3437 掃描認得各種讀外面檔案的寫法：完整路徑、換行接、format! 接、一段一段接、往上一層', () => {
  const at = 'app/src-tauri/src/bridge/x.rs'
  const seen = src => outsideReads(src, at)
  const doc = 'docs/開發紀律.md'
  for (const src of [
    `include_str!("../../../../${doc}")`,
    `Path::new(env!("CARGO_MANIFEST_DIR")).join("../../${doc}")`,
    `concat!(env!("CARGO_MANIFEST_DIR"), "/../../${doc}")`,
    `format!("{}/../../${doc}", env!("CARGO_MANIFEST_DIR"))`,
    `format!("{root}/../../${doc}")`,
    'Path::new(env!("CARGO_MANIFEST_DIR"))\n        .join("..").join("..")\n        .join("docs")\n        .join("開發紀律.md")',
    'Path::new("..").join("..").join("docs").join("開發紀律.md")',
    'repo_root().join("docs").join("開發紀律.md")',
    'let mut p = root();\n    p.push("docs");\n    p.push("開發紀律.md");',
    `read_repo("${doc}")`,
  ]) assert.ok(seen(src).files.includes(doc), src)
  for (const src of [
    'let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");\n    let f = root.join(name);',
    'let up = "..";\n    Path::new(env!("CARGO_MANIFEST_DIR")).join(up).join(up)',
    'format!("{}/../../docs/{name}", env!("CARGO_MANIFEST_DIR"))',
    'Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join(name)',
    'Path::new(env!("CARGO_MANIFEST_DIR"))\n        .ancestors().nth(2)',
  ]) assert.equal(seen(src).pieced, true, src)
  for (const src of ['Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("bridge/core.rs")', 'safe_name("../../etc/passwd")', 'include_str!("../../tauri.conf.json")']) assert.deepEqual(seen(src), { files: [], pieced: false }, src)
})

test('#3437 Rust 程式碼讀的每個外面的檔案都判為要跑；拼路徑的只准已登記的那幾支（新的要先查它讀到哪）', () => {
  const targets = new Map(), pieced = []
  for (const f of rustFiles()) {
    const got = outsideReads(read(f), f, PIECED[f])
    for (const target of got.files) targets.set(target, f)
    if (got.pieced) pieced.push(f)
  }
  assert.ok(targets.size > 40, `掃描失效：只找到 ${targets.size} 個`)
  for (const want of ['shared/i18n/en.json', 'docs/通知種類.md', 'docs/設定值清單.md', 'site_official/public/ads.json', 'app/ui/lib/launch/stuck-screens.mjs', 'app/ui/pages/list/list.js', 'app/ui/pages/askpass/askpass.html', 'app/ui/lib/account/context-usage.mjs', 'supabase/functions/_shared/groups.ts', 'release/auto_publish.mjs']) assert.ok(targets.has(want), `掃描失效：沒找到 ${want}`)
  const linux = read('.github/workflows/asn-linux-build.yml')
  for (const [target, from] of targets) {
    const todo = `${from} 讀 ${target}，要加進 ci/scope.mjs 的 RUST_READS 與 asn-linux-build.yml 推主線的路徑`
    assert.equal(rustScopeOf([target]).rust, true, todo)
    assert.equal(pushScope(linux, [target]).run, true, todo)
  }
  assert.deepEqual(pieced.sort(), Object.keys(PIECED).sort(), '拼路徑讀外面檔案的 Rust 檔跟登記的不同：先查它讀到哪些檔、加進 RUST_READS，再登記到這支的 PIECED')
})

test('#3437 Linux 建置的 scope 那段 shell 真的跑：只改畫面或測試不跑 Rust；整包、推主線、判斷不出來都照跑', { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }, () => {
  const { scope } = loadWorkflow(read('.github/workflows/asn-linux-build.yml'), 'asn-linux-build.yml').wf.jobs
  assert.equal(scope.steps.filter(x => x.env?.HEAD_REF === '${{ github.head_ref }}').length, 1, '整包的分支名要從 github.head_ref 傳進來，不然整包也會略過 Rust')
  const run = (event, files, { fail = false, checkedOut = true, node = null, ref = 'oyster/x' } = {}) => runScopeStep(scope, event, files, fail, checkedOut, node, { HEAD_REF: ref }).got.rust
  assert.equal(run('pull_request', ['app/test/ui/x.test.mjs']), 'false')
  assert.equal(run('pull_request', ['app/ui/lib/chat/x.mjs', 'docs/a.md', 'supabase/migrations/1.sql']), 'false')
  assert.equal(run('pull_request', ['docs/a.md']), 'false')
  for (const f of ['app/ui/lib/launch/stuck-screens.mjs', 'docs/設定值清單.md', 'site_official/public/ads.json']) assert.equal(run('pull_request', [f]), 'true', f)
  assert.equal(run('pull_request', ['app/test/ui/x.test.mjs', 'app/src-tauri/src/a.rs']), 'true')
  assert.equal(run('pull_request', ['app/test/ui/x.test.mjs'], { ref: 'pack/0.4-1' }), 'true', '整包合併前照舊全跑')
  assert.equal(run('push', ['app/test/ui/x.test.mjs']), 'true', '推主線一律跑')
  assert.equal(run('pull_request', []), 'true', '沒有檔名')
  assert.equal(run('pull_request', ['app/test/ui/x.test.mjs'], { fail: true }), 'true', '抓不到檔名')
  assert.equal(run('pull_request', ['app/test/ui/x.test.mjs'], { checkedOut: false }), 'true', '沒取出判斷程式')
  assert.equal(run('pull_request', ['app/test/ui/x.test.mjs'], { node: '看不懂' }), 'true', '判斷輸出不認得')
})
