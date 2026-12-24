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
  'deploy/a.sh',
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
  'app/src-tauri/src/askpass/tests.rs': ['app/ui'],
  'app/src-tauri/src/bridge/compact/tests_rounds.rs': ['app/ui/lib/account'],
  'app/src-tauri/src/bridge/tests/sys_alert_it.rs': [''],
  'app/src-tauri/src/relay/group_cards_5961_tests.rs': ['supabase/functions/_shared'],
}

test('#3437 Rust 程式碼裡寫到的每個外面的檔案都判為要跑（新增一處 include_str! 沒登記，這條會紅）', () => {
  const targets = new Map()
  for (const f of rustFiles()) {
    for (const [, lit] of read(f).matchAll(/"([^"\\:%\n]+\.[a-z]{2,5})"/g)) {
      const bare = lit.replace(/^\/+/, '')
      for (const base of [path.posix.dirname(f), 'app/src-tauri', '', ...PIECED[f] ?? []]) {
        const target = path.posix.normalize(path.posix.join(base, bare))
        if (target.startsWith('..') || target.startsWith('app/src-tauri/') || !target.includes('/')) continue
        if (isFile(target)) targets.set(target, f)
      }
    }
  }
  assert.ok(targets.size > 40, `掃描失效：只找到 ${targets.size} 個`)
  for (const want of ['shared/i18n/en.json', 'docs/通知種類.md', 'docs/設定值清單.md', 'site_official/public/ads.json', 'app/ui/lib/launch/stuck-screens.mjs', 'app/ui/pages/list/list.js', 'app/ui/pages/askpass/askpass.html', 'app/ui/lib/account/context-usage.mjs', 'supabase/functions/_shared/groups.ts', 'release/auto_publish.mjs']) assert.ok(targets.has(want), `掃描失效：沒找到 ${want}`)
  for (const [target, from] of targets) assert.equal(rustScopeOf([target]).rust, true, `${from} 讀 ${target}，要加進 ci/scope.mjs 的 RUST_READS 與 asn-linux-build.yml 推主線的路徑`)
})

test('#3437 路徑拆開拼的讀檔只准已登記的那幾支（新的要先查它讀到哪）', () => {
  const pieced = line => /CARGO_MANIFEST_DIR|manifest\(\)/.test(line) && /"[^"]*\.\.[^"]*"/.test(line) && !/"[^"]+\/[^"/]+\.[a-z]{2,5}"/.test(line)
  const found = rustFiles().filter(f => read(f).split('\n').some(pieced))
  assert.deepEqual(found.sort(), Object.keys(PIECED).sort())
})

test('#3437 Linux 建置的 scope 那段 shell 真的跑：只改畫面或測試不跑 Rust；整包、推主線、判斷不出來都照跑', { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }, () => {
  const { scope } = loadWorkflow(read('.github/workflows/asn-linux-build.yml'), 'asn-linux-build.yml').wf.jobs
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
