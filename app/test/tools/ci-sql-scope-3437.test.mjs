import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { SQL_SKIP, SQL_UI_READS, sqlScopeOf } from '../../../ci/scope.mjs'
import { importSpecs } from '../helpers/import-specs.mjs'
import { loadWorkflow } from '../helpers/workflow-model.mjs'
import { BASH, runScopeStep } from '../helpers/workflow-pr-gate.mjs'

const repo = new URL('../../../', import.meta.url)
const read = f => fs.readFileSync(new URL(f, repo), 'utf8')
const exists = f => fs.existsSync(new URL(f, repo))
const isFile = f => fs.statSync(new URL(f, repo), { throwIfNoEntry: false })?.isFile() ?? false
const wf = read('.github/workflows/asn-linux-build.yml').replace(/\r\n/g, '\n')
const sqlOf = files => sqlScopeOf(files).sql

const TABLE = [
  ['只改後台 migration', ['supabase/migrations/20261216070000_site_record_key.sql'], true],
  ['只改後台函式', ['supabase/functions/_shared/partners.ts'], true],
  ['只改 SQL 測試', ['supabase/test/acct_roster_sql.test.mjs'], true],
  ['只改共用向量', ['shared/test-vectors/model-id.json'], true],
  ['只改畫面共用層（SQL 測試會匯入）', ['app/ui/lib/chat/chat-note.mjs'], true],
  ['只改畫面共用層裡 SQL 測試讀的檔', ['app/ui/lib/mobile/mobile-launch.mjs'], true],
  ['只改通知種類登記表（SQL 測試會讀）', ['docs/通知種類.md'], true],
  ['只改用量供應商文件（SQL 測試會讀）', ['docs/design/USAGE-VENDORS.md'], true],
  ['只改跨界讀的 Rust', ['app/src-tauri/src/inbox_mode.rs'], true],
  ['只改登入網域比對的 Rust', ['app/src-tauri/src/agent_setup/device_login.rs', 'app/src-tauri/src/device/device_relay.rs'], true],
  ['只改跨界匯入的 release 檔', ['release/migration_risk.mjs'], true],
  ['只改 release 共用暫存目錄（github_release 匯入）', ['release/tmp_dir.mjs'], true],
  ['只改跨界匯入的 build/lib', ['build/lib/root.mjs'], true],
  ['只改執行器', ['ci/run-root-tests.mjs'], true],
  ['只改重試判斷腳本', ['ci/retry-external.sh'], true],
  ['只改跨界讀的基準檔', ['app/test/golden/op-note-3163.json'], true],
  ['只改跨界匯入的測試輔助', ['app/test/helpers/tmp-dir.mjs'], true],
  ['只改這支 workflow 本身', ['.github/workflows/asn-linux-build.yml'], true],
  ['表外路徑在 sql 判斷行預設跑（只改表外路徑時 core 閘門整支不跑，端到端以 workflow-yaml 的 builder／appx 列為準）', ['unknown-top/x.mjs'], true],
  ['app 底下的表外路徑預設跑', ['app/unknown/x.bin'], true],
  ['畫面頂層新檔預設跑', ['app/ui/new-entry.mjs'], true],
  ['根目錄表外檔預設跑', ['.gitignore'], true],
  ['只改畫面頁面', ['app/ui/pages/m/boot.mjs'], false],
  ['只改畫面零件與樣式', ['app/ui/parts/setting-home.mjs', 'app/ui/themes/base/base.css', 'app/ui/shells/transports.mjs', 'app/ui/img/logo.svg'], false],
  ['只改節點測試', ['app/test/ui/x.test.mjs', 'app/test/tools/y.test.mjs', 'app/test/golden/css-orphans-baseline.json'], false],
  ['只改畫面共用層裡 SQL 測試碰不到的檔', ['app/ui/lib/mobile/mobile-speak.mjs', 'app/ui/lib/x.mjs'], false],
  ['只改 Rust 其餘部分', ['app/src-tauri/src/foo.rs', 'app/src-tauri/Cargo.toml', 'app/src-tauri/gen/android/app/x.kt'], false],
  ['只改文件', ['docs/開發紀律.md', 'README.md', 'AGENTS.md'], false],
  ['只改官網與 console 與預覽站與網頁版', ['site_official/public/index.html', 'site_webapp/deploy.mjs', 'site_liff/build.mjs', 'site_console/public/index.html', 'site_demo/check.mjs', 'site_download/x.html'], false],
  ['只改 plugins 與 deploy', ['plugins/muse/test/test_x.py', 'deploy/x.sh', 'cloudflare/x.mjs'], false],
  ['只改其他 workflow 與共用 action', ['.github/workflows/asn-node-tests.yml', '.github/actions/asn-node-setup/action.yml'], false],
  ['只改 release 與 build 與 ci 其餘部分', ['release/tag_check.mjs', 'build/dicebear-entry.mjs', 'ci/scope.mjs'], false],
  ['只改相依清單', ['app/package.json', 'app/package-lock.json'], false],
  ['混合：畫面頁面加文件', ['app/ui/pages/m/boot.mjs', 'docs/a.md'], false],
  ['混合：畫面頁面加共用層就跑', ['app/ui/pages/m/boot.mjs', 'app/ui/lib/chat/chat-note.mjs'], true],
  ['混合：文件加通知種類就跑', ['docs/a.md', 'docs/通知種類.md'], true],
  ['混合：節點測試加後台就跑', ['app/test/ui/x.test.mjs', 'supabase/migrations/1.sql'], true],
]

test('#3437 sql-tests 範圍表：改到哪些路徑一定跑 SQL 測試', () => {
  assert.equal(sqlOf([]), true, '空清單預設跑')
  for (const [label, files, want] of TABLE) assert.equal(sqlOf(files), want, label)
})

const entries = () => {
  const names = fs.readdirSync(new URL('supabase/test/', repo)).filter(f => f.endsWith('.test.mjs') && (f.includes('_sql') || f.includes('login_domains')))
  assert.ok(names.length > 200, `SQL 測試入口只找到 ${names.length} 支，挑檔規則可能變了`)
  return [...names.map(f => `supabase/test/${f}`), 'supabase/test/run_root_tests.test.mjs', 'supabase/test/retry_external.test.mjs', 'ci/run-root-tests.mjs']
}

const closure = () => {
  const seen = new Set(entries())
  const walk = file => {
    for (const spec of importSpecs(read(file)).filter(s => s.startsWith('.'))) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec))
      if (!seen.has(target) && exists(target)) { seen.add(target); walk(target) }
    }
  }
  entries().forEach(walk)
  return seen
}

test('#3437 SQL 測試真的會匯入的檔，全部都判為要跑（匯入推導，改了匯入關係這條會紅）', () => {
  const seen = closure()
  assert.ok(seen.size > 300, `匯入推導失效：只找到 ${seen.size} 個檔`)
  for (const want of ['app/ui/lib/chat/chat-note.mjs', 'supabase/functions/_shared/partners.ts', 'release/migration_risk.mjs', 'build/lib/root.mjs', 'app/test/helpers/tmp-dir.mjs']) assert.ok(seen.has(want), `匯入推導沒找到 ${want}`)
  for (const f of seen) assert.equal(sqlOf([f]), true, `${f}：被 SQL 測試匯入，卻判成略過（app/ui/lib 底下的加進 ci/scope.mjs 的 SQL_UI_READS）`)
})

const isDir = f => fs.statSync(new URL(f, repo), { throwIfNoEntry: false })?.isDirectory() ?? false
const ROOT_TOPS = fs.readdirSync(repo, { withFileTypes: true }).filter(e => e.isDirectory() && !['.git', 'node_modules'].includes(e.name)).map(e => `${e.name}/`)
const fromTop = text => ROOT_TOPS.some(t => text.startsWith(t))

const readTargets = (src, file) => {
  const literals = [...src.matchAll(/['"`]([^'"`\s]+)['"`]/g)].map(m => m[1])
  const joined = [...src.matchAll(/\b(?:join|resolve)\(([^()\n]*)\)/g)].map(m => [...m[1].matchAll(/['"`]([^'"`\s]+)['"`]/g)].map(x => x[1]).join('/'))
  const targets = new Set(), pieced = new Set()
  for (const text of new Set([...literals, ...joined])) {
    if (/\$\{|\*|:\/\/|[%\\]/.test(text) || text.length > 200) continue
    const target = text.startsWith('../') || text.startsWith('./') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), text)) : fromTop(text) ? path.posix.normalize(text) : null
    if (!target || target.startsWith('..')) continue
    if (isFile(target)) { targets.add(target); continue }
    if (file.startsWith('app/ui/')) continue
    if (target.endsWith('/') || isDir(target)) { targets.add(`${target.replace(/\/$/, '')}/x.txt`); continue }
    const dir = path.posix.dirname(target), head = path.posix.basename(target)
    if (isDir(dir) && fs.readdirSync(new URL(`${dir}/`, repo)).some(name => name.startsWith(head))) pieced.add(target)
    else targets.add(target)
  }
  return { targets: [...targets], pieced: [...pieced] }
}

test('#3437 掃描認得各種讀檔寫法：檔案、整個資料夾（有沒有尾斜線都算）、根目錄寫法、join、只寫開頭再接名字', () => {
  const at = 'supabase/test/x_sql.test.mjs'
  const cases = [
    ["read('../../app/ui/lib/mobile/mobile-speak.mjs')", 'app/ui/lib/mobile/mobile-speak.mjs'],
    ["readdirSync(new URL('../../app/ui/lib/notice', import.meta.url))", 'app/ui/lib/notice/x.txt'],
    ["readdirSync(new URL('../../app/ui/lib/notice/', import.meta.url))", 'app/ui/lib/notice/x.txt'],
    ["path.join(root, 'app/ui/lib/notice')", 'app/ui/lib/notice/x.txt'],
    ["path.join(root, 'app', 'ui', 'lib', 'notice')", 'app/ui/lib/notice/x.txt'],
    ["read('site_webapp/deploy.mjs')", 'site_webapp/deploy.mjs'],
    ["read('site_liff/build.mjs')", 'site_liff/build.mjs'],
  ]
  for (const [src, want] of cases) {
    assert.ok(readTargets(src, at).targets.includes(want), src)
    assert.equal(sqlOf([want]), false, `${want}：這裡要用平常會略過的檔，才證明沒登記會紅`)
  }
  assert.deepEqual(readTargets("read('../../app/ui/lib/mobile/mobile-' + name)", at).pieced, ['app/ui/lib/mobile/mobile-'])
  assert.deepEqual(readTargets("read('app/ui/lib/mobile/mobile-' + name)", at).pieced, ['app/ui/lib/mobile/mobile-'])
})

const PIECED_OK = []

test('#3437 SQL 測試讀的檔（路徑字面）解析出來，沒有一個落在略過名單；只寫開頭再接名字的要先登記', () => {
  const seen = closure()
  const targets = new Set(), pieced = new Set()
  for (const f of seen) {
    const got = readTargets(read(f), f)
    got.targets.forEach(t => targets.add(t))
    got.pieced.forEach(t => pieced.add(`${f} → ${t}`))
  }
  for (const want of ['docs/通知種類.md', 'docs/design/USAGE-VENDORS.md', 'shared/test-vectors/model-id.json', 'app/test/golden/op-note-3163.json', 'ci/retry-external.sh', 'app/src-tauri/src/inbox_mode.rs', 'app/src-tauri/src/agent_setup/claude_login.rs', 'app/src-tauri/src/secret_remote/link.rs']) assert.ok(targets.has(want), `讀檔目標解析失效：沒解析到 ${want}`)
  for (const t of targets) assert.equal(sqlOf([t]), true, `${t}：SQL 測試讀它，卻判成略過（app/ui/lib 底下的加進 ci/scope.mjs 的 SQL_UI_READS）`)
  assert.deepEqual([...pieced].sort(), PIECED_OK, '只寫開頭再接名字的讀檔：先查它讀到哪些檔、確認都判跑，再登記到 PIECED_OK')
})

test('#3437 SQL_UI_READS 沒有過期：排好序、不重複、每支都還在', () => {
  assert.deepEqual(SQL_UI_READS, [...new Set(SQL_UI_READS)].sort())
  for (const f of SQL_UI_READS) {
    assert.ok(isFile(f), `${f}：檔案不在了，從 ci/scope.mjs 的 SQL_UI_READS 刪掉或改成新位置`)
    assert.ok(SQL_SKIP.some(re => re.test(f)), `${f}：不在略過範圍，不用列`)
  }
})

test('#3437 scope 那段 shell 真的跑：只改 SQL 測試碰不到的畫面檔不跑；判斷不出來照跑', { skip: BASH ? false : '找不到 bash（Windows 需要 Git Bash）' }, () => {
  const { scope } = loadWorkflow(wf, 'asn-linux-build.yml').wf.jobs
  const run = (event, files, fail = false, checkedOut = true, node = null) => runScopeStep(scope, event, files, fail, checkedOut, node).got.sql
  assert.equal(run('pull_request', ['app/ui/lib/mobile/mobile-speak.mjs']), 'false')
  assert.equal(run('pull_request', ['app/ui/lib/mobile/mobile-launch.mjs']), 'true')
  assert.equal(run('push', ['app/ui/lib/mobile/mobile-speak.mjs']), 'true', '推主線一律跑')
  assert.equal(run('pull_request', ['app/ui/lib/mobile/mobile-speak.mjs'], true), 'true', '抓不到檔名')
  assert.equal(run('pull_request', ['app/ui/lib/mobile/mobile-speak.mjs'], false, false), 'true', '沒取出判斷程式')
  assert.equal(run('pull_request', ['app/ui/lib/mobile/mobile-speak.mjs'], false, true, '看不懂'), 'true', '判斷輸出不認得')
})

const DYNAMIC_OK = [
  /^supabase\//,
  /^\.\.\/(migrations|rollback|functions)\//,
  /^\.\.\/\$\{(f|dir)\}/,
  /^\.\.\/\.\.\/\$\{f\}$/,
  /^app\/src-tauri\/src\/\$\{file\}$/,
]

test('#3437 SQL 測試的動態讀檔只准已登記的形狀（新的動態路徑要先確認讀到哪）', () => {
  const seen = closure()
  const found = new Set()
  for (const f of seen) {
    if (!f.startsWith('supabase/test/')) continue
    for (const m of read(f).matchAll(/`([^`]*\$\{[^`]*)`/g)) {
      const lit = m[1]
      if (lit.startsWith('../') || fromTop(lit)) found.add(lit)
    }
  }
  assert.ok(found.size > 10, `動態路徑掃描失效：只找到 ${found.size} 個`)
  for (const lit of found) assert.ok(DYNAMIC_OK.some(re => re.test(lit)), `${lit}：沒登記的動態讀檔形狀，要確認它讀的範圍都在判跑清單裡再登記`)
})

test('#3437 sql-tests 工作看 scope 輸出、矩陣四份、清單抓不到與非 PR 一律跑', () => {
  const job = wf.match(/^  sql-tests:\n([\s\S]*?)(?=^  \S|(?![\s\S]))/m)?.[1] ?? ''
  assert.ok(job, '找不到 sql-tests 工作')
  assert.match(job, /needs: scope\n/)
  assert.match(job, /if: \$\{\{ needs\.scope\.outputs\.sql == 'true' \}\}/)
  assert.match(job, /shard: \[1, 2, 3, 4\]/)
  assert.match(job, /--shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\}/)
  assert.match(job, /node ci\/run-root-tests\.mjs _sql login_domains/)
  assert.doesNotMatch(job, /continue-on-error|\|\| true/)
  assert.match(wf, /win=true; adr=true; smk=true; sql=true; core=true/, 'sql 預設要跑')
  assert.match(wf, /if \[ "\$EVENT" = "pull_request" \]/, '只有 PR 才依改動略過，push 與手動觸發全跑')
  assert.match(wf, /\[ -n "\$files" \]/, '改動清單抓不到或為空時不略過')
  assert.match(wf, /previous_filename/, '改名前的舊路徑也要算進改動')
  assert.match(wf, /if \[ "\$core" = false \][^\n]*docs\/\(通知種類\|design\/USAGE-VENDORS\)\\\.md\$\|supabase\//, '只改通知種類、用量供應商文件或 supabase/ 時 core 不跑也不能把 sql 關掉')
})
