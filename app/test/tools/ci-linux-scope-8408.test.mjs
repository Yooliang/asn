import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LINUX_SMOKE, linuxBuildLine, linuxBuildScope } from '../../../ci/scope.mjs'
import { evaluate, extractMergeSha, pathsMatch } from '../../../ci/premerge-check.mjs'
import { loadWorkflow } from '../helpers/workflow-model.mjs'
import { BASH, runScopeStep, scopeStepRun } from '../helpers/workflow-pr-gate.mjs'

const root = new URL('../../../', import.meta.url)
const YAML = fs.readFileSync(new URL('.github/workflows/asn-linux-build.yml', root), 'utf8').replace(/\r\n/g, '\n')
const linuxBuild = loadWorkflow(YAML, 'asn-linux-build.yml').wf
const runScope = (event, files, { fail = false, checkedOut = true, node = null, job = linuxBuild.jobs.scope } = {}) => runScopeStep(job, event, files, fail, checkedOut, node)
const scopeOfFiles = (files, headRef = 'oyster/x', yaml = YAML) => {
  const { hits, ...got } = linuxBuildScope(yaml, files, headRef)
  return got
}
const asText = got => Object.fromEntries(Object.entries(got).map(([k, v]) => [k, String(v)]))
const skipWithoutBash = { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }

const ALL = { windows: true, android: true, smoke: true, sql: true, core: true, rust: true }
const NONE = { windows: false, android: false, smoke: false, sql: true, core: true, rust: true }
const OFF = { windows: false, android: false, smoke: false, sql: false, core: false, rust: false }
const SCOPE_TABLE = [
  ['push main', 'push', ['docs/x.md'], ALL],
  ['gh 失敗', 'pull_request', ['app/ui/x.mjs'], ALL, true],
  ['沒有檔名', 'pull_request', [], ALL],
  ['只改 docs', 'pull_request', ['docs/開發紀律.md'], OFF],
  ['只改 Rust', 'pull_request', ['app/src-tauri/src/x.rs'], { ...NONE, windows: true, sql: false }],
  ['只改手機專案', 'pull_request', ['app/src-tauri/gen/android/app/x.kt'], { ...NONE, android: true, sql: false }],
  ['Cargo 設定', 'pull_request', ['app/src-tauri/Cargo.lock'], { ...NONE, windows: true, android: true, sql: false }],
  ['只改 Rust 的其他資料夾與測試檔：sql 不跑', 'pull_request', ['app/src-tauri/src/bridge/core.rs', 'app/src-tauri/tests/fixtures/term-screens/a.txt', 'app/src-tauri/src/inbox_mode/partner_tests.rs'], { ...NONE, windows: true, sql: false }],
  ['Rust 加後台檔：sql 照跑', 'pull_request', ['app/src-tauri/src/x.rs', 'supabase/migrations/1.sql'], { ...NONE, windows: true, sql: true }],
  ['Rust 加文件：sql 不跑（文件不是 SQL 測試讀的，#3437）', 'pull_request', ['app/src-tauri/src/x.rs', 'docs/a.md'], { ...NONE, windows: true, sql: false }],
  ['SQL 測試讀 link.rs', 'pull_request', ['app/src-tauri/src/secret_remote/link.rs'], { ...NONE, windows: true, sql: true }],
  ['SQL 測試讀 device_login.rs', 'pull_request', ['app/src-tauri/src/agent_setup/device_login.rs'], { ...NONE, windows: true, sql: true }],
  ['SQL 測試讀 claude_login.rs', 'pull_request', ['app/src-tauri/src/vendors/claude/claude_login_flow.rs'], { ...NONE, windows: true, sql: true }],
  ['SQL 測試讀 codex_device_login.rs', 'pull_request', ['app/src-tauri/src/vendors/codex/codex_device_login.rs'], { ...NONE, windows: true, sql: true }],
  ['SQL 測試讀 device_relay.rs', 'pull_request', ['app/src-tauri/src/device/device_relay.rs'], { ...NONE, windows: true, sql: true }],
  ['SQL 測試讀 inbox_mode.rs', 'pull_request', ['app/src-tauri/src/inbox_mode.rs'], { ...NONE, windows: true, sql: true }],
  ['同名不同路徑不誤判', 'pull_request', ['app/src-tauri/src/bridge/link.rs', 'app/src-tauri/src/x/inbox_mode.rs'], { ...NONE, windows: true, sql: false }],
  ['只改畫面頁面：sql 不跑（#3437）', 'pull_request', ['app/ui/pages/x.mjs'], { ...NONE, rust: false, smoke: true, sql: false }],
  ['只改畫面共用層裡 SQL 測試會匯入的檔：sql 照跑（#3437）', 'pull_request', ['app/ui/lib/chat/chat-note.mjs'], { ...NONE, rust: false, smoke: true, sql: true }],
  ['只改畫面共用層裡 SQL 測試碰不到的檔：sql 不跑（#3437）', 'pull_request', ['app/ui/lib/x.mjs'], { ...NONE, rust: false, smoke: true, sql: false }],
  ['只改通知種類登記表：sql 與 rust 照跑、其餘不跑（SQL 測試與 Rust 測試都會讀，#3437）', 'pull_request', ['docs/通知種類.md'], NONE],
  ['只改用量供應商文件：sql 照跑、其餘不跑（SQL 測試會讀，core 覆寫不准蓋掉，#3437）', 'pull_request', ['docs/design/USAGE-VENDORS.md'], { ...OFF, sql: true }],
  ['只改後台函式共用檔：sql 照跑、其餘不跑（SQL 測試會匯入，core 覆寫不准蓋掉，#3437）', 'pull_request', ['supabase/functions/_shared/partners.ts'], { ...OFF, sql: true }],
  ['只改冒煙測試資料', 'pull_request', ['app/test/smoke/x.mjs'], { ...NONE, rust: false, smoke: true, sql: false }],
  ['只改冒煙會讀的 Rust 指令登記：冒煙要跑（#3437）', 'pull_request', ['app/src-tauri/src/lib.rs'], { ...NONE, windows: true, smoke: true, sql: false }],
  ['只改冒煙用的假後台：冒煙要跑（#3437）', 'pull_request', ['app/test/fake-relay.mjs'], { ...NONE, smoke: true, sql: false }],
  ['只改截圖工具：這支不管的資料夾，整支都不跑', 'pull_request', ['relay/asn/scripts/smoke-ui.mjs'], OFF],
  ['已不存在的 relay/asn/scripts 跟核心檔一起改：不觸發冒煙（#4888 死樣式）', 'pull_request', ['app/test/ui/x.test.mjs', 'relay/asn/scripts/smoke/x.mjs', 'relay/asn/scripts/ui-shots/x.mjs', 'relay/asn/scripts/settings-effects/x.mjs'], { ...NONE, sql: true }],
  ['只改官網：這支不管的資料夾，整支都不跑', 'pull_request', ['site_official/public/index.html'], OFF],
  ['只改後台網址設定的原始檔：要跑冒煙', 'pull_request', ['shared/backend-config.mjs'], { ...NONE, smoke: true }],
  ['只改別的 workflow', 'pull_request', ['.github/workflows/site-deploy.yml'], OFF],
  ['文件加畫面：照常跑', 'pull_request', ['docs/a.md', 'app/ui/x.mjs'], { ...NONE, smoke: true }],
  ['只改 prep.mjs', 'pull_request', ['release/prep.mjs'], { ...NONE, smoke: true, sql: false }],
  ['app/package.json', 'pull_request', ['app/package.json'], { ...NONE, smoke: true, sql: false }],
  ['app/package-lock.json', 'pull_request', ['app/package-lock.json'], { ...NONE, smoke: true, sql: false }],
  ['build/ 底下', 'pull_request', ['build/x.mjs'], { ...NONE, windows: true, smoke: true, sql: false }],
  ['ci/retry-external.sh', 'pull_request', ['ci/retry-external.sh'], { ...NONE, windows: true }],
  ['只改測試：sql 不跑（#3437）', 'pull_request', ['app/test/ui/x.test.mjs'], { ...NONE, rust: false, sql: false }],
  ['搬出 app/ui（舊檔名也算）', 'pull_request', ['docs/moved.md', 'app/ui/pages/old.mjs'], { ...NONE, rust: false, smoke: true, sql: false }],
  ['本檔', 'pull_request', ['.github/workflows/asn-linux-build.yml'], ALL],
  ['shared 底下其他資料檔：不跑冒煙', 'pull_request', ['shared/test-vectors/a.json'], NONE],
  ['長得像但不是（app/uix、builder/）', 'pull_request', ['app/uix/a.js', 'builder/a'], NONE],
  ['長得像但不是（builder/、appx/）：整支都不跑', 'pull_request', ['builder/a', 'appx/b'], OFF],
  ['畫面檔名帶引號與命令替換', 'pull_request', ['app/ui/$(touch PWNED3)".js'], { ...NONE, smoke: true }],
  ['檔名帶引號與命令替換只當字串', 'pull_request', ['docs/$(touch PWNED).md', 'docs/"; touch PWNED2; echo ".md'], OFF],
]
test('scope：「檔名清單 → core／rust／windows／android／smoke／sql」的表', () => {
  for (const [label, event, files, want, fail] of SCOPE_TABLE) {
    if (event !== 'pull_request' || fail) continue
    assert.deepEqual(scopeOfFiles(files), want, label)
  }
})

test('#8408 scope 那段 shell 真的跑：判得出來照抄六個值；推主線、gh 失敗、沒有檔名、取不出程式全跑', skipWithoutBash, () => {
  const real = ['push main', 'gh 失敗', '沒有檔名', '只改 Rust', '畫面檔名帶引號與命令替換', '檔名帶引號與命令替換只當字串']
  const rows = SCOPE_TABLE.filter(([label]) => real.includes(label))
  assert.equal(rows.length, real.length, '表格改名後，這裡要跟著改')
  for (const [label, event, files, want, fail] of rows) {
    const { got, extra } = runScope(event, files, { fail })
    assert.deepEqual(got, asText(want), label)
    assert.deepEqual(extra, [], `${label}：檔名被當成命令執行了（多出檔案 ${extra.join('、')}）`)
  }
  assert.deepEqual(runScope('pull_request', ['docs/a.md'], { checkedOut: false }).got, asText(ALL))
})

test('#8408 判斷輸出少一項、多一截或看不懂，六個值全跑', skipWithoutBash, () => {
  const good = linuxBuildLine(OFF)
  assert.deepEqual(runScope('pull_request', ['docs/a.md'], { node: good }).got, asText(OFF))
  for (const node of ['', '看不懂', good.replace(' sql=false', ''), `${good} x`, `x ${good}`, good.replace('sql=false', 'sql=no'), good.replaceAll(' ', '\n')]) {
    assert.deepEqual(runScope('pull_request', ['docs/a.md'], { node }).got, asText(ALL), JSON.stringify(node))
  }
})

test('#8408 流程檔只呼叫一次 --linux-build，六個值都從它取，不在流程檔另寫路徑判斷', () => {
  const run = scopeStepRun(linuxBuild.jobs.scope)
  assert.equal(run.match(/node ci\/scope\.mjs/g)?.length, 1)
  assert.match(run, /env -u GH_TOKEN node ci\/scope\.mjs --linux-build \.github\/workflows\/asn-linux-build\.yml/)
  ;['core', 'rust', 'win', 'adr', 'smk', 'sql'].forEach((name, i) => assert.ok(run.includes(`${name}=\${BASH_REMATCH[${i + 1}]}`), name))
  assert.doesNotMatch(run, /grep|app\/|supabase|docs\//)
  assert.match(run, /previous_filename/, '列檔要同時取改名前的舊檔名')
})

test('#8408 core 不跑時壓掉平台各項，sql 只在通知種類、用量供應商文件或 supabase/ 才留', () => {
  const narrow = "on:\n  push:\n    paths:\n      - 'app/**'\n"
  assert.deepEqual(scopeOfFiles(['.github/workflows/asn-linux-build.yml'], 'oyster/x', narrow), OFF)
  assert.deepEqual(scopeOfFiles(['docs/通知種類.md'], 'oyster/x', narrow), { ...OFF, sql: true })
  assert.deepEqual(scopeOfFiles(['docs/design/USAGE-VENDORS.md'], 'oyster/x', narrow), { ...OFF, sql: true })
  assert.deepEqual(scopeOfFiles(['supabase/migrations/1.sql'], 'oyster/x', narrow), { ...OFF, sql: true })
  assert.deepEqual(scopeOfFiles(['shared/test-vectors/a.json'], 'oyster/x', narrow), OFF)
  assert.deepEqual(scopeOfFiles(['shared/test-vectors/a.json', 'docs/a b 中文.md'], 'pack/0.4-1', narrow), OFF)
  assert.equal(scopeOfFiles(['shared/test-vectors/a.json', 'docs/通知種類.md'], 'oyster/x', narrow).sql, true)
})

test('#8408 多個檔合起來判：整包分支、改名的新舊路徑、檔名帶空白與中文', () => {
  assert.equal(scopeOfFiles(['app/test/ui/x.test.mjs']).rust, false)
  assert.equal(scopeOfFiles(['app/test/ui/x.test.mjs'], 'pack/0.4-1').rust, true)
  assert.equal(scopeOfFiles(['app/test/ui/x.test.mjs'], '').rust, false)
  assert.deepEqual(scopeOfFiles(['docs/moved 搬走.md', 'app/src-tauri/gen/android/舊 檔.kt']), { ...NONE, android: true, sql: false })
  assert.deepEqual(scopeOfFiles(['app/src-tauri/gen/android/a.kt', 'app/src-tauri/src/x.rs', 'app/ui/pages/頁 面.mjs']), { ...NONE, windows: true, android: true, smoke: true, sql: false })
  assert.deepEqual(scopeOfFiles([]), ALL)
})

const CORE_SAMPLES = ['docs/開發紀律.md', 'docs/release/a.md', 'docs/releasex.md', 'site/a.html', 'site_official/public/index.html', 'shared/backend-config.mjs', 'relay/asn/scripts/smoke-ui.mjs', 'supabase/functions/x/index.ts', 'supabase/functions/_shared/login_domains.json', 'supabase/functions/_shared/secret_remote.ts', 'supabase/functions/_shared/other.ts', 'supabase/migrations/1.sql', 'supabase/rollback/1.sql', 'supabase/test/a.test.mjs', 'supabase/tools/a.mjs', 'supabase/config.toml', '.github/workflows/asn-linux-build.yml', '.github/workflows/site-deploy.yml', 'ci/run-root-tests.mjs', 'ci/retry-external.sh', 'ci/x/y.mjs', 'release/a.mjs', 'build/a.mjs', 'plugins/a/b.json', 'service/a.sh', 'app/a.mjs', 'shared/a.json', 'README.md', 'patches/wezterm/a.patch']
test('#3893 PR 不再用路徑篩選觸發，改由 scope 的 core 決定；core 認的檔跟推主線的路徑清單一模一樣（兩邊不准分家）', () => {
  const on = linuxBuild.doc.on
  assert.equal(on.pull_request, null, 'pull_request 底下不准再寫條件，每張 PR 都要觸發，閘才會回報')
  const pushPaths = on.push.paths
  assert.ok(pushPaths.length >= 15 && pushPaths.includes('app/**'), `推主線的路徑清單讀不到：${pushPaths}`)
  for (const f of [...CORE_SAMPLES, ...pushPaths.map(p => p.replace('**', 'x/y.txt'))]) {
    const want = pathsMatch(pushPaths, f)
    assert.equal(scopeOfFiles([f]).core, want, `${f}：推主線會${want ? '' : '不'}跑，PR 的 core 要一樣`)
  }
})

test('#3893 scope 取不出程式或判斷失敗時，core 當成在範圍', skipWithoutBash, () => {
  assert.equal(runScope('pull_request', ['docs/a.md']).got.core, 'false')
  assert.equal(runScope('pull_request', ['docs/a.md'], { checkedOut: false }).got.core, 'true')
})

test('#3893 純文件 PR 只跑 scope 和閘、不取出完整程式：合併前檢查從 scope 的紀錄拿到這輪測的合併提交，判可合', { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }, () => {
  const { got, log } = runScope('pull_request', ['docs/開發紀律.md'])
  assert.deepEqual(got, asText(OFF))
  const merge = 'c'.repeat(40)
  assert.equal(extractMergeSha(log, 1), merge, `scope 的紀錄沒有這輪的合併提交：${log}`)
  assert.equal(extractMergeSha(log, 2), null, '別張 PR 的不算')
  assert.equal(runScope('push', ['app/a.mjs']).log.includes(merge), false, '推主線不印')
  const head = 'a'.repeat(40), mainTip = 'b'.repeat(40)
  const result = evaluate({ prHeadSha: head, mainTip, workflows: [{ name: 'ASN Linux 建置', shouldRun: true, run: { status: 'completed', conclusion: 'success' }, merge: { sha: extractMergeSha(log, 1), parents: [mainTip, head] } }] })
  assert.deepEqual(result.reasons, [])
  assert.equal(result.ok, true)
})
