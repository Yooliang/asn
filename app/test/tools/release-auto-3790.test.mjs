import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUTO_RELEASE_EVERY_MS, STUCK_ROUNDS_TO_POST, autoReleaseRound, checkRollupProblems, lineBlockers, realTagCheck, tagPlan, versionOfBranch } from '../../../release/release_auto.mjs'
import { diffProblems } from '../../../release/diff_check.mjs'
import { parseArgs } from '../../../release/auto_publish.mjs'

const MERGE = 'b'.repeat(40)
const file = (name, minus, plus) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1,3 +1,3 @@\n x\n-${minus}\n+${plus}\n y\n`
const goodPatch = [
  file('app/package.json', '  "version": "0.3.30",', '  "version": "0.3.31",'),
  file('app/src-tauri/tauri.conf.json', '  "version": "0.3.30",', '  "version": "0.3.31",'),
  file('app/src-tauri/Cargo.toml', 'version = "0.3.30"', 'version = "0.3.31"'),
  file('app/src-tauri/Cargo.lock', 'version = "0.3.30"', 'version = "0.3.31"'),
  'diff --git a/app/CHANGELOG.md b/app/CHANGELOG.md\n--- a/app/CHANGELOG.md\n+++ b/app/CHANGELOG.md\n@@ -1,2 +1,5 @@\n+## 0.3.31（2026-12-16）\n+\n+- 改善：甲\n x\n',
].join('')

test('#3790 差異內容：版本檔只准動版本那一行，更新說明不在這裡比（#5099）', () => {
  assert.deepEqual(diffProblems(goodPatch, '0.3.31'), [])
  const sneaky = goodPatch.replace('+version = "0.3.31"', '+version = "0.3.31"\n+build = "x.rs"')
  assert.match(diffProblems(sneaky, '0.3.31').join(), /Cargo.toml 改的不只是版本那一行/)
  const other = goodPatch.replace('-  "version": "0.3.30",', '-  "name": "asn",')
  assert.match(diffProblems(other, '0.3.31').join(), /不只是版本/)
  const del = goodPatch.replace('@@ -1,2 +1,5 @@', '@@ -1,2 +1,5 @@\n-舊的一行')
  assert.deepEqual(diffProblems(del, '0.3.31'), [], '更新說明刪行由 changelogProblems 逐字比對擋，這裡不比')
  const junk = goodPatch.replace('+- 改善：甲', '+- 改善：甲\n+curl evil')
  assert.deepEqual(diffProblems(junk, '0.3.31'), [], '更新說明內容由 changelogProblems 把關，這裡不比')
  assert.match(diffProblems(`${goodPatch}diff --git a/x b/x\nnew file mode 100644\n`, '0.3.31').join(), /改名、新增、刪除/)
  assert.match(diffProblems(goodPatch.split('diff --git a/app/src-tauri/Cargo.lock')[0], '0.3.31').join(), /差異裡沒有 app\/src-tauri\/Cargo.lock/)
})

test('#3790 差異內容：新增的版本要等於分支版號，更新說明標題不在這裡比（#5099）', () => {
  assert.match(diffProblems(goodPatch.replace('+version = "0.3.31"', '+version = "9.9.9"'), '0.3.31').join(), /Cargo.toml 新的版本不是這一版/)
  assert.match(diffProblems(goodPatch.replace('+  "version": "0.3.31",', '+  "version": "0.3.99",'), '0.3.31').join(), /package.json 新的版本不是這一版/)
  assert.match(diffProblems(goodPatch, '0.3.32').join(), /新的版本不是這一版/)
  assert.deepEqual(diffProblems(goodPatch.replace('+## 0.3.31（2026-12-16）', '+## 0.3.99（2026-12-16）'), '0.3.31'), [], '更新說明標題版號由 changelogProblems 擋')
  const hidden = goodPatch.replace('+- 改善：甲', '+- 改善：甲\n+++ b/evil\n+--- a/evil')
  assert.deepEqual(diffProblems(hidden, '0.3.31'), [])
  const hiddenRemoval = goodPatch.replace('@@ -1,2 +1,5 @@', '@@ -1,2 +1,5 @@\n--- 舊的一行')
  assert.deepEqual(diffProblems(hiddenRemoval, '0.3.31'), [])
})

test('#3790 檢查結果：舊式狀態要成功、略過與中立算過', () => {
  assert.deepEqual(checkRollupProblems([{ __typename: 'StatusContext', context: 'ci', state: 'SUCCESS' }]), [])
  assert.match(checkRollupProblems([{ __typename: 'StatusContext', context: 'ci', state: 'PENDING' }]).join(), /ci/)
  assert.deepEqual(checkRollupProblems([{ name: 'a', status: 'COMPLETED', conclusion: 'NEUTRAL' }]), [])
})

test('#3790 標籤計畫：電腦、Linux、手機三個，已有的略過', () => {
  const plan = tagPlan('0.3.31', new Set(['v0.3.31']))
  assert.deepEqual(plan.map(p => [p.tag, p.exists]), [['v0.3.31', true], ['android-v0.3.31', false], ['linux-v0.3.31', false]])
  assert.equal(versionOfBranch('release/0.3.31'), '0.3.31')
  assert.equal(versionOfBranch('release/0.3.31-x'), null)
})

test('#5099 發版線 PR 內文有「發版前要處理」或舊名「併之前要處理」都擋打標籤', () => {
  const base = {
    state: 'OPEN', isDraft: true, isCrossRepository: false,
    author: { login: 'bot' }, title: 'release: 0.3.31（發版線，不合併）',
    headRefName: 'release/0.3.31', headRefOid: 'a'.repeat(40), labels: [],
    files: ['app/package.json', 'app/src-tauri/tauri.conf.json', 'app/src-tauri/Cargo.toml', 'app/src-tauri/Cargo.lock', 'app/CHANGELOG.md'],
    patch: goodPatch,
  }
  const body = h => `起點：${'b'.repeat(40)}\n\n### ${h}\n- 官網不收這一條，發版前要改寫（#9）`
  assert.deepEqual(lineBlockers({ ...base, body: `起點：${'b'.repeat(40)}` }, { authors: ['bot'] }), [])
  assert.match(lineBlockers({ ...base, body: body('發版前要處理') }, { authors: ['bot'] }).join(), /發版前要處理/)
  assert.match(lineBlockers({ ...base, body: body('併之前要處理') }, { authors: ['bot'] }).join(), /併之前要處理/, '改名前開的發版線 PR 用舊段落名，一樣要擋')
})

const ok = { status: 0, stderr: '' }

test('#3790 常駐的一輪：10 分鐘內不重做，合併後立刻再跑一輪並在群組說一聲', () => {
  const posts = []
  const seen = []
  let clock = 1000
  const deps = { git: () => ok, gh: () => ok, log: () => {}, now: () => clock }
  const results = [{ status: 'merged', text: '版號 0.3.31 已合回主線' }, { status: 'tagged', text: '發版線 0.3.32 已打標籤：v0.3.32' }]
  const opts = { dryRunOnly: false }
  const r = autoReleaseRound(opts, deps, (t, o) => { posts.push([t, o]) }, { run: o => { seen.push(o.dryRun); return results.shift() } })
  assert.equal(r.status, 'merged')
  assert.equal(r.follow.status, 'tagged')
  assert.deepEqual(seen, [false, false])
  assert.equal(posts.length, 1)
  assert.match(posts[0][0], /已合回主線.*已打標籤/)
  assert.equal(posts[0][1].noAlert, true)
  clock += AUTO_RELEASE_EVERY_MS - 1
  assert.equal(autoReleaseRound(opts, deps, () => assert.fail('不該說話'), { run: () => assert.fail('不該跑') }), null)
})

test('#3790 卡住的同一個原因連續 6 輪才貼一次群組，換原因或恢復就重算', () => {
  const posts = []
  const deps = { git: () => ok, gh: () => ok, log: () => {}, now: () => clock }
  let clock = 0
  let text = 'A'
  const run = () => ({ status: 'blocked', text })
  const round = () => { clock += AUTO_RELEASE_EVERY_MS; autoReleaseRound({}, deps, t => posts.push(t), { run }) }
  for (let i = 0; i < STUCK_ROUNDS_TO_POST - 1; i++) round()
  assert.equal(posts.length, 0)
  round()
  assert.equal(posts.length, 1)
  for (let i = 0; i < 10; i++) round()
  assert.equal(posts.length, 1)
  text = 'B'
  for (let i = 0; i < STUCK_ROUNDS_TO_POST; i++) round()
  assert.equal(posts.length, 2)
})

test('#3790 開關預設關、--auto-release 才開', () => {
  assert.equal(parseArgs([]).autoRelease, false)
  assert.equal(parseArgs(['--auto-release']).autoRelease, true)
  assert.match(parseArgs(['--auto-release', '--ack', 'x']).error ?? '', /只能搭配常駐或巡檢/)
})

function realWorld({ version = '0.3.31', pluginVersion = version, parentRuns, ancestor = true } = {}) {
  const files = {
    'app/package.json': `{ "version": "${version}" }`,
    'app/src-tauri/tauri.conf.json': `{ "version": "${version}" }`,
    'plugins/claude-mod/.claude-plugin/plugin.json': `{ "version": "${pluginVersion}" }`,
    'app/src-tauri/Cargo.toml': `[package]\nname = "asn"\nversion = "${version}"\n`,
    'app/src-tauri/Cargo.lock': `[[package]]\nname = "asn"\nversion = "${version}"\n`,
    'app/CHANGELOG.md': `## ${version}（2026-12-16）\n- 改善：甲\n`,
  }
  const git = args => {
    if (args[0] === 'show') { const f = files[args[1].split(':')[1]]; return f === undefined ? { status: 1, stdout: '', stderr: 'x' } : { status: 0, stdout: f, stderr: '' } }
    if (args[0] === 'merge-base') return { status: ancestor ? 0 : 1, stdout: '', stderr: '' }
    if (args[0] === 'rev-parse') return { status: 0, stdout: `${'d'.repeat(40)}\n`, stderr: '' }
    return { status: 0, stdout: '', stderr: '' }
  }
  const runs = parentRuns ?? [{ databaseId: 1, workflowName: 'ASN Node 測試', status: 'completed', conclusion: 'success', createdAt: '2026-12-16T00:00:00Z' }, { databaseId: 2, workflowName: 'ASN 後端測試', status: 'completed', conclusion: 'success', createdAt: '2026-12-16T00:00:00Z' }]
  const gh = () => ({ status: 0, stdout: JSON.stringify(runs), stderr: '' })
  return realTagCheck({ git, gh })
}

test('#3790 真的標籤檢查接進來：版號、更新說明、在主線上、上一個提交的主線檢查都對才過', () => {
  assert.equal(realWorld()('v0.3.31', 'v', MERGE).ok, true)
  assert.equal(realWorld()('linux-v0.3.31', 'linux-v', MERGE).ok, true)
  assert.equal(realWorld()('android-v0.3.31', 'android-v', MERGE).ok, true)
  assert.match(realWorld({ version: '0.3.30' })('v0.3.31', 'v', MERGE).problems.join(), /版本是 0\.3\.30/)
  assert.match(realWorld({ pluginVersion: '0.3.30' })('v0.3.31', 'v', MERGE).problems.join(), /plugin\.json 的版本是 0\.3\.30/)
  assert.match(realWorld({ ancestor: false })('v0.3.31', 'v', MERGE).problems.join(), /不在 origin\/main/)
  const red = [{ databaseId: 1, workflowName: 'ASN Node 測試', status: 'completed', conclusion: 'failure', createdAt: '2026-12-16T00:00:00Z' }]
  assert.match(realWorld({ parentRuns: red })('v0.3.31', 'v', MERGE).problems.join(), /ASN Node 測試.*失敗|沒有跑過/)
})

test('#2022 帶 --dry-run-only 時開線後的打標籤與合回仍真跑，只有正式發佈不跑', () => {
  const seen = []
  let clock = 1000
  const deps = { git: () => ok, gh: () => ok, log: () => {}, now: () => clock }
  autoReleaseRound({ dryRunOnly: true }, deps, () => {}, { run: o => { seen.push(o.dryRun); return { status: 'tagged', text: 'x' } } })
  assert.deepEqual(seen, [false], '--dry-run-only 不能讓打標籤變成只報告')
})
