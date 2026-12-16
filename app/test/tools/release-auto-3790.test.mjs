import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUTO_RELEASE_EVERY_MS, STUCK_ROUNDS_TO_POST, autoReleaseOnce, autoReleaseRound, checkRollupProblems, diffProblems, mergeBlockers, realTagCheck, rewriteRows, tagPlan, versionOfBranch } from '../../../release/release_auto.mjs'
import { COMMIT_PATHS } from '../../../release/release-tag.mjs'
import { parseArgs } from '../../../release/auto_publish.mjs'

const HEAD = 'a'.repeat(40)
const MERGE = 'b'.repeat(40)
const green = [{ __typename: 'CheckRun', name: 'node', status: 'COMPLETED', conclusion: 'SUCCESS' }, { __typename: 'CheckRun', name: 'site', status: 'COMPLETED', conclusion: 'SKIPPED' }]
const AUTHORS = ['release-bot']
const file = (name, minus, plus) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1,3 +1,3 @@\n x\n-${minus}\n+${plus}\n y\n`
const goodPatch = [
  file('app/package.json', '  "version": "0.3.30",', '  "version": "0.3.31",'),
  file('app/src-tauri/tauri.conf.json', '  "version": "0.3.30",', '  "version": "0.3.31",'),
  file('app/src-tauri/Cargo.toml', 'version = "0.3.30"', 'version = "0.3.31"'),
  file('app/src-tauri/Cargo.lock', 'version = "0.3.30"', 'version = "0.3.31"'),
  'diff --git a/app/CHANGELOG.md b/app/CHANGELOG.md\n--- a/app/CHANGELOG.md\n+++ b/app/CHANGELOG.md\n@@ -1,2 +1,5 @@\n+## 0.3.31（2026-12-16）\n+\n+- 改善：甲\n x\n',
].join('')
const pr = (over = {}) => ({ isCrossRepository: false, author: { login: 'release-bot' }, patch: goodPatch, state: 'OPEN', isDraft: false, title: 'release: 0.3.31', headRefName: 'release/0.3.31', headRefOid: HEAD, mergeable: 'MERGEABLE', labels: [], body: `## 說明\n範圍是 v0.3.30 之後到主線 ${'e'.repeat(40)}。\n更新說明`, files: COMMIT_PATHS.map(path => ({ path })), statusCheckRollup: green, ...over })

test('#3790 版本 PR 條件都齊才放行，少一項就列出原因', () => {
  assert.deepEqual(mergeBlockers(pr(), { authors: AUTHORS }), [])
  const cases = [
    [{ headRefName: 'work/x' }, /不是版本 PR/],
    [{ state: 'CLOSED' }, /不是開著/],
    [{ isDraft: true }, /草稿/],
    [{ title: 'x' }, /標題/],
    [{ mergeable: 'CONFLICTING' }, /不能合併/],
    [{ labels: [{ name: '停發版' }] }, /停發版/],
    [{ body: '### 併之前要處理\n- 超過上限' }, /要人處理/],
    [{ files: [{ path: 'app/CHANGELOG.md' }, { path: 'app/ui/a.mjs' }] }, /版本檔與更新說明以外/],
    [{ files: [] }, /讀不到 PR 改了哪些檔/],
    [{ headRefOid: '' }, /最新提交/],
    [{ isCrossRepository: true }, /自己的分支/],
    [{ author: { login: 'someone-else' } }, /發版帳號/],
    [{ author: null }, /發版帳號/],
    [{ patch: '' }, /讀不到 PR 的差異/],
    [{ statusCheckRollup: [] }, /還沒有任何檢查/],
    [{ statusCheckRollup: [...green, { name: 'x', status: 'IN_PROGRESS' }] }, /還在跑/],
    [{ statusCheckRollup: [...green, { name: 'x', status: 'COMPLETED', conclusion: 'FAILURE' }] }, /沒過/],
  ]
  for (const [over, re] of cases) assert.match(mergeBlockers(pr(over), { authors: AUTHORS }).join('；'), re, JSON.stringify(over).slice(0, 60))
})

test('#3790 別人開的版本 PR、沒有發版帳號清單，都不放行', () => {
  assert.match(mergeBlockers(pr()).join('；'), /發版帳號/)
  assert.match(mergeBlockers(pr(), { authors: [] }).join('；'), /發版帳號/)
})

test('#3790 差異內容：版本檔只准動版本那一行，更新說明只准新增', () => {
  assert.deepEqual(diffProblems(goodPatch, '0.3.31'), [])
  const sneaky = goodPatch.replace('+version = "0.3.31"', '+version = "0.3.31"\n+build = "x.rs"')
  assert.match(diffProblems(sneaky, '0.3.31').join(), /Cargo.toml 改的不只是版本那一行/)
  const other = goodPatch.replace('-  "version": "0.3.30",', '-  "name": "asn",')
  assert.match(diffProblems(other, '0.3.31').join(), /不只是版本/)
  const del = goodPatch.replace('@@ -1,2 +1,5 @@', '@@ -1,2 +1,5 @@\n-舊的一行')
  assert.match(diffProblems(del, '0.3.31').join(), /CHANGELOG.md 有被刪掉的行/)
  const junk = goodPatch.replace('+- 改善：甲', '+- 改善：甲\n+curl evil')
  assert.match(diffProblems(junk, '0.3.31').join(), /不是標題或條列/)
  assert.match(diffProblems(`${goodPatch}diff --git a/x b/x\nnew file mode 100644\n`, '0.3.31').join(), /改名、新增、刪除/)
  assert.match(diffProblems(goodPatch.split('diff --git a/app/src-tauri/Cargo.lock')[0], '0.3.31').join(), /差異裡沒有 app\/src-tauri\/Cargo.lock/)
})

test('#3790 差異內容：新增的版本要等於分支版號，標題也要是這一版，++／-- 開頭的內容行照樣算', () => {
  assert.match(diffProblems(goodPatch.replace('+version = "0.3.31"', '+version = "9.9.9"'), '0.3.31').join(), /Cargo.toml 新的版本不是這一版/)
  assert.match(diffProblems(goodPatch.replace('+  "version": "0.3.31",', '+  "version": "0.3.99",'), '0.3.31').join(), /package.json 新的版本不是這一版/)
  assert.match(diffProblems(goodPatch, '0.3.32').join(), /新的版本不是這一版/)
  assert.match(diffProblems(goodPatch.replace('+## 0.3.31（2026-12-16）', '+## 0.3.99（2026-12-16）'), '0.3.31').join(), /標題不是這一版/)
  const hidden = goodPatch.replace('+- 改善：甲', '+- 改善：甲\n+++ b/evil\n+--- a/evil')
  assert.match(diffProblems(hidden, '0.3.31').join(), /不是標題或條列/)
  const hiddenRemoval = goodPatch.replace('@@ -1,2 +1,5 @@', '@@ -1,2 +1,5 @@\n--- 舊的一行')
  assert.match(diffProblems(hiddenRemoval, '0.3.31').join(), /CHANGELOG.md 有被刪掉的行/)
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

const ok = { status: 0, stderr: '' }
function world({ author = 'release-bot', cross = false, mainVersion = '0.3.30', tags = ['v0.3.30', 'linux-v0.3.30', 'android-v0.3.30'], open = [], view = pr(), merged = [], mergeStatus = 0, pushStatus = 0, issues = [], issueStatus = 0, issueListRaw = null, lag = false, lookupFails = false, updatedBranch = false, rebasedBranch = false, mergesLookupFails = false } = {}) {
  const calls = []
  const w = { mainVersion, tags: [...tags], merged: [...merged] }
  const git = args => {
    calls.push(['git', ...args].join(' '))
    if (args[0] === 'fetch') return { ...ok, stdout: '' }
    if (args[0] === 'show') return { ...ok, stdout: JSON.stringify({ version: w.mainVersion }) }
    if (args[0] === 'rev-parse') {
      if (lookupFails) return { status: 1, stdout: '', stderr: 'bad' }
      const at = args.at(-1)
      const START = 'e'.repeat(40)
      const NEWER = 'f'.repeat(40)
      const table = { 'origin/main': lag || rebasedBranch ? NEWER : START, [`${MERGE}^1`]: lag || rebasedBranch ? NEWER : START, [`${MERGE}^2`]: HEAD, [`${'e'.repeat(8)}^{commit}`]: START }
      return table[at] ? { ...ok, stdout: `${table[at]}\n` } : { status: 1, stdout: '', stderr: 'unknown' }
    }
    if (args[0] === 'merge-base') return lookupFails ? { status: 1, stdout: '', stderr: 'bad' } : { ...ok, stdout: `${(rebasedBranch ? 'f' : 'e').repeat(40)}\n` }
    if (args[0] === 'rev-list') { if (mergesLookupFails && args.includes('--merges')) return { status: 1, stdout: '', stderr: 'bad' }; return { ...ok, stdout: args.includes('--merges') ? `${updatedBranch ? 1 : 0}\n` : '3\n' } }
    if (args[0] === 'ls-remote') return { ...ok, stdout: w.tags.map(t => `${'c'.repeat(40)}\trefs/tags/${t}`).join('\n') }
    if (args[0] === 'push') { if (!pushStatus) w.tags.push(args[2].split('/').pop()); return { status: pushStatus, stdout: '', stderr: 'denied' } }
    return { ...ok, stdout: '' }
  }
  const gh = args => {
    calls.push(['gh', ...args].join(' '))
    if (args[0] === 'api') return { ...ok, stdout: 'release-bot\n' }
    if (args[0] === 'issue') return args[1] === 'list' ? { ...ok, stdout: issueListRaw ?? JSON.stringify(issues) } : { status: issueStatus, stdout: '', stderr: 'no issue' }
    if (args[1] === 'diff') return { ...ok, stdout: goodPatch }
    if (args[1] === 'list' && args.includes('merged')) return { ...ok, stdout: JSON.stringify(w.merged.map(m => ({ body: pr().body, isCrossRepository: cross, author: { login: author }, ...m }))) }
    if (args[1] === 'list') return { ...ok, stdout: JSON.stringify(open) }
    if (args[1] === 'view') return { ...ok, stdout: JSON.stringify({ ...view, author: { login: author }, isCrossRepository: cross }) }
    if (args[1] === 'merge') {
      if (!mergeStatus) { w.mainVersion = '0.3.31'; w.merged = [{ number: 7, headRefName: 'release/0.3.31', mergeCommit: { oid: MERGE } }] }
      return { status: mergeStatus, stdout: '', stderr: 'no' }
    }
    return { ...ok, stdout: '' }
  }
  const tagCheckLog = []
  const tagCheck = (tag, prefix, sha) => { tagCheckLog.push([tag, sha]); return w.gate?.(tag) ?? { ok: true, problems: [] } }
  return { w, git, gh, calls, tagCheck, tagCheckLog, logs: [], log(m) { this.logs.push(m) } }
}
const run = (x, extra = {}) => autoReleaseOnce({ git: x.git, gh: x.gh, log: m => x.log(m), tagCheck: x.tagCheck, ...extra })

const REWRITE_BODY = `範圍是 v0.3.30 之後到主線 ${'e'.repeat(40)}。\n` + '### 標題帶內部用語、沒進更新說明的單號\n- `改善：asn-cli 的 x` ← #11\n\n### 合併包有列、但找不到合併紀錄的單號\n#12（請人工確認要不要寫進更新說明）\n\n### 必填檢查\n- [x] x'

test('#4521 內部用語與找不到紀錄的段落不再擋合併，只有官網收不下的「併之前要處理」擋', () => {
  assert.deepEqual(mergeBlockers(pr({ body: REWRITE_BODY }), { authors: AUTHORS }), [])
  assert.match(mergeBlockers(pr({ body: '### 併之前要處理\n- 超過上限' }), { authors: AUTHORS }).join('；'), /要人處理/)
})

test('#4521 合併後開「重寫更新說明」的單：列出條目、掛 0.3、已有同名單不重開、開單失敗不影響發版', () => {
  const open = [{ number: 7, headRefName: 'release/0.3.31' }]
  const a = world({ open, view: pr({ body: REWRITE_BODY }) })
  const r = run(a)
  assert.equal(r.status, 'merged')
  const made = a.calls.find(c => c.startsWith('gh issue create'))
  assert.match(made, /--milestone 0\.3 --title 重寫 0\.3\.31 更新說明 --body /)
  assert.match(made, /asn-cli 的 x.*#11/s)
  assert.match(made, /#12/)
  assert.match(r.text, /已開單/)
  const dup = world({ open, view: pr({ body: REWRITE_BODY }), issues: [{ number: 9, title: '重寫 0.3.31 更新說明' }] })
  assert.match(run(dup).text, /已有單，沒重開/)
  assert.equal(dup.calls.some(c => c.startsWith('gh issue create')), false)
  const bad = world({ open, view: pr({ body: REWRITE_BODY }), issueStatus: 1 })
  const rb = run(bad)
  assert.equal(rb.status, 'merged')
  assert.match(rb.text, /開重寫更新說明的單失敗/)
  const garbled = world({ open, view: pr({ body: REWRITE_BODY }), issueListRaw: '<html>' })
  const rg = run(garbled)
  assert.equal(rg.status, 'merged')
  assert.match(rg.text, /查「重寫 0\.3\.31 更新說明」有沒有單失敗，沒開單/)
  assert.equal(garbled.calls.some(c => c.startsWith('gh issue create')), false)
  const none = world({ open, view: pr() })
  run(none)
  assert.equal(none.calls.some(c => c.startsWith('gh issue')), false)
})

test('#4521 版本 PR 內文是 CRLF 換行、標題行尾有空白，也收得到要重寫的條目', () => {
  const crlf = REWRITE_BODY.replace(/\n/g, '\r\n').replace('### 標題帶內部用語、沒進更新說明的單號', '### 標題帶內部用語、沒進更新說明的單號  ')
  assert.deepEqual(rewriteRows(crlf), rewriteRows(REWRITE_BODY))
  assert.equal(rewriteRows(crlf).length, 2)
  const x = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }], view: pr({ body: crlf }) })
  assert.match(run(x).text, /已開單/)
})

test('#4521 只報告模式不開單，只說會開', () => {
  const x = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }], view: pr({ body: REWRITE_BODY }) })
  const r = run(x, { dryRun: true })
  assert.equal(r.status, 'would-merge')
  assert.match(r.text, /會開單/)
  assert.equal(x.calls.some(c => c.startsWith('gh issue')), false)
})

test('#3790 沒有版本 PR、標籤也齊全：什麼都不做', () => {
  const x = world()
  const r = run(x)
  assert.equal(r.status, 'idle')
  assert.equal(x.calls.some(c => /pr merge|push/.test(c)), false)
})

test('#3790 條件齊了：用 --match-head-commit 合併，合完接著給三個標籤打在合併提交上', () => {
  const x = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }] })
  const r = run(x)
  assert.equal(r.status, 'merged')
  const merge = x.calls.find(c => /pr merge/.test(c))
  assert.match(merge, new RegExp(`--merge --match-head-commit ${HEAD}`))
  const second = run(x)
  assert.equal(second.status, 'tagged')
  assert.deepEqual(x.calls.filter(c => c.startsWith('git push')).sort(), ['v0.3.31', 'android-v0.3.31', 'linux-v0.3.31'].sort().map(t => `git push origin ${MERGE}:refs/tags/${t}`))
  assert.deepEqual(x.tagCheckLog.map(l => l[1]), [MERGE, MERGE, MERGE])
})

test('#3790 別人開的或跨倉庫的版本 PR：不合併、也不照它的合併提交打標籤', () => {
  for (const over of [{ author: 'someone-else' }, { cross: true }]) {
    const a = world({ ...over, open: [{ number: 7, headRefName: 'release/0.3.31' }] })
    assert.equal(run(a).status, 'blocked')
    assert.equal(a.calls.some(c => /pr merge/.test(c)), false)
    const b = world({ ...over, mainVersion: '0.3.31', tags: ['v0.3.30'], merged: [{ number: 7, headRefName: 'release/0.3.31', mergeCommit: { oid: MERGE } }] })
    run(b)
    assert.equal(b.calls.some(c => c.startsWith('git push')), false)
  }
})

test('#3790 版本 PR 的差異多了別的改動：不合併', () => {
  const x = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }] })
  const gh = x.gh
  x.gh = args => (args[1] === 'diff' ? { status: 0, stdout: `${goodPatch}diff --git a/app/ui/a.mjs b/app/ui/a.mjs\n--- a/app/ui/a.mjs\n+++ b/app/ui/a.mjs\n@@ -1 +1 @@\n-a\n+b\n`, stderr: '' } : gh(args))
  const r = run(x)
  assert.equal(r.status, 'blocked')
  assert.equal(x.calls.some(c => /pr merge/.test(c)), false)
})

test('#3790 版本 PR 還有一項沒過：不合併', () => {
  const x = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }], view: pr({ statusCheckRollup: [...green, { name: 'x', status: 'QUEUED' }] }) })
  const r = run(x)
  assert.equal(r.status, 'blocked')
  assert.equal(x.calls.some(c => /pr merge/.test(c)), false)
})

test('#3790 開著兩張版本 PR：不合併', () => {
  const x = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }, { number: 8, headRefName: 'release/0.3.32' }] })
  assert.equal(run(x).status, 'blocked')
  assert.equal(x.calls.some(c => /pr merge/.test(c)), false)
})

test('#3790 標籤檢查沒過就等：沒過的不推，過的照推；閘不略過', () => {
  const x = world({ mainVersion: '0.3.31', tags: ['v0.3.30'], merged: [{ number: 7, headRefName: 'release/0.3.31', mergeCommit: { oid: MERGE } }] })
  x.w.gate = tag => (tag === 'linux-v0.3.31' ? { ok: false, problems: ['主線檢查還在跑'] } : { ok: true, problems: [] })
  const r = run(x)
  assert.equal(r.status, 'tagged')
  assert.equal(x.calls.some(c => c.includes('linux-v0.3.31') && c.startsWith('git push')), false)
  assert.equal(x.calls.filter(c => c.startsWith('git push')).length, 2)
  assert.match(x.logs.join(), /linux-v0\.3\.31.*主線檢查還在跑/)
})

test('#3790 主線版號沒有對應已合併的版本 PR：不自動打標籤', () => {
  const x = world({ mainVersion: '0.3.31', tags: ['v0.3.30'], merged: [] })
  const r = run(x)
  assert.equal(r.status, 'idle')
  assert.equal(x.calls.some(c => c.startsWith('git push')), false)
})

test('#3790 只報告模式：條件齊了也不合併、標籤也不推', () => {
  const a = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }] })
  assert.equal(run(a, { dryRun: true }).status, 'would-merge')
  assert.equal(a.calls.some(c => /pr merge/.test(c)), false)
  const b = world({ mainVersion: '0.3.31', tags: ['v0.3.30'], merged: [{ number: 7, headRefName: 'release/0.3.31', mergeCommit: { oid: MERGE } }] })
  run(b, { dryRun: true })
  assert.equal(b.calls.some(c => c.startsWith('git push')), false)
})

test('#3790 合併失敗與推標籤失敗都不當成成功', () => {
  const a = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }], mergeStatus: 1 })
  assert.equal(run(a).status, 'error')
  const b = world({ mainVersion: '0.3.31', tags: ['v0.3.30'], merged: [{ number: 7, headRefName: 'release/0.3.31', mergeCommit: { oid: MERGE } }], pushStatus: 1 })
  assert.equal(run(b).status, 'waiting')
})

test('#3790 常駐的一輪：10 分鐘內不重做，合併後立刻接著打標籤並在群組說一聲', () => {
  const x = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }] })
  const posts = []
  const deps = { git: x.git, gh: x.gh, log: m => x.log(m), now: () => clock }
  let clock = 1000
  const opts = { dryRunOnly: false }
  const r = autoReleaseRound(opts, deps, (t, o) => { posts.push([t, o]) }, { run: o => autoReleaseOnce({ ...o, tagCheck: x.tagCheck }) })
  assert.equal(r.status, 'merged')
  assert.equal(r.follow.status, 'tagged')
  assert.equal(posts.length, 1)
  assert.match(posts[0][0], /已自動合併.*已打標籤/)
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

function realWorld({ version = '0.3.31', parentRuns, ancestor = true } = {}) {
  const files = {
    'app/package.json': `{ "version": "${version}" }`,
    'app/src-tauri/tauri.conf.json': `{ "version": "${version}" }`,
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
  assert.match(realWorld({ ancestor: false })('v0.3.31', 'v', MERGE).problems.join(), /不在 origin\/main/)
  const red = [{ databaseId: 1, workflowName: 'ASN Node 測試', status: 'completed', conclusion: 'failure', createdAt: '2026-12-16T00:00:00Z' }]
  assert.match(realWorld({ parentRuns: red })('v0.3.31', 'v', MERGE).problems.join(), /ASN Node 測試.*失敗|沒有跑過/)
})


test('#4604 主線在版本 PR 開出後又進了包：不合併，講明原因，不靜默', () => {
  const x = world({ lag: true, open: [{ number: 7, headRefName: 'release/0.3.31' }] })
  const r = run(x)
  assert.equal(r.status, 'blocked')
  assert.match(r.text, /又合進 3 個提交.*更新說明沒列到.*重開/)
  assert.equal(x.calls.some(c => /pr merge/.test(c)), false)
})

test('#4604 查不到版本 PR 的起點或主線：寧可不合併', () => {
  const x = world({ lookupFails: true, open: [{ number: 7, headRefName: 'release/0.3.31' }] })
  const r = run(x)
  assert.equal(r.status, 'blocked')
  assert.match(r.text, /查不到版本 PR 的起點或主線/)
  assert.equal(x.calls.some(c => /pr merge/.test(c)), false)
})

test('#4604 合併提交已經帶進後來才合進主線的包（人工合併或搶在檢查之間）：不打標籤，講明原因', () => {
  const x = world({ lag: true, mainVersion: '0.3.31', tags: ['v0.3.30'], merged: [{ number: 7, headRefName: 'release/0.3.31', mergeCommit: { oid: MERGE } }] })
  const r = run(x)
  assert.equal(r.status, 'waiting')
  assert.match(r.text, /帶進了版本 PR 開出之後才合進主線的 3 個提交.*不打標籤/)
  assert.equal(x.calls.some(c => c.startsWith('git push')), false)
  assert.equal(x.tagCheckLog.length, 0)
})

test('#4604 合併提交查不到父提交：不打標籤', () => {
  const x = world({ lookupFails: true, mainVersion: '0.3.31', tags: ['v0.3.30'], merged: [{ number: 7, headRefName: 'release/0.3.31', mergeCommit: { oid: MERGE } }] })
  const r = run(x)
  assert.equal(r.status, 'waiting')
  assert.match(r.text, /查不到版本 PR 合併提交的父提交/)
  assert.equal(x.calls.some(c => c.startsWith('git push')), false)
})

test('#4604 版本 PR 有好幾個提交、主線沒動：照樣能合，合完也照樣能打標籤', () => {
  const x = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }] })
  assert.equal(run(x).status, 'merged')
  assert.ok(x.calls.some(c => c === `git merge-base ${HEAD} ${'e'.repeat(40)}`), '起點用 merge-base 算，不用 head 的上一個提交')
  assert.equal(x.calls.some(c => c === `git rev-parse --verify --quiet ${HEAD}^`), false)
  assert.equal(run(x).status, 'tagged')
  assert.equal(x.calls.some(c => c === `git rev-parse --verify --quiet ${MERGE}^2^`), false)
})

test('#4604 版本 PR 更新分支把主線併進來：合併前擋下，講明原因，不靜默', () => {
  const x = world({ updatedBranch: true, open: [{ number: 7, headRefName: 'release/0.3.31' }] })
  const r = run(x)
  assert.equal(r.status, 'blocked')
  assert.match(r.text, /版本 PR 分支併入過主線.*更新說明可能沒列到.*重開/)
  assert.equal(x.calls.some(c => /pr merge/.test(c)), false)
})

test('#4604 更新分支後人工合併：打標籤前擋下，不打標籤', () => {
  const x = world({ updatedBranch: true, mainVersion: '0.3.31', tags: ['v0.3.30'], merged: [{ number: 7, headRefName: 'release/0.3.31', mergeCommit: { oid: MERGE } }] })
  const r = run(x)
  assert.equal(r.status, 'waiting')
  assert.match(r.text, /版本分支併入過主線.*不打標籤/)
  assert.equal(x.calls.some(c => c.startsWith('git push')), false)
  assert.equal(x.tagCheckLog.length, 0)
})

test('#4604 版本 PR 用 rebase 更新分支（沒有合併提交）：起點不等於內文截止點，合併前擋下，不靜默', () => {
  const x = world({ rebasedBranch: true, open: [{ number: 7, headRefName: 'release/0.3.31' }] })
  const r = run(x)
  assert.equal(r.status, 'blocked')
  assert.match(r.text, /起點和內文的範圍截止點不一樣.*rebase.*更新說明可能沒列到.*重開/)
  assert.equal(x.calls.some(c => /pr merge/.test(c)), false)
})

test('#4604 rebase 更新分支後人工合併：打標籤前擋下，不打標籤', () => {
  const x = world({ rebasedBranch: true, mainVersion: '0.3.31', tags: ['v0.3.30'], merged: [{ number: 7, headRefName: 'release/0.3.31', mergeCommit: { oid: MERGE } }] })
  const r = run(x)
  assert.equal(r.status, 'waiting')
  assert.match(r.text, /起點和內文的範圍截止點不一樣.*不打標籤/)
  assert.equal(x.calls.some(c => c.startsWith('git push')), false)
  assert.equal(x.tagCheckLog.length, 0)
})

test('#4604 內文沒有範圍截止點：合併前與打標籤前都擋，不靜默放行', () => {
  const a = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }], view: pr({ body: '## 說明\n更新說明' }) })
  assert.equal(run(a).status, 'blocked')
  assert.match(run(world({ open: [{ number: 7, headRefName: 'release/0.3.31' }], view: pr({ body: '## 說明\n更新說明' }) })).text, /讀不到版本 PR 內文的範圍截止點/)
  assert.equal(a.calls.some(c => /pr merge/.test(c)), false)
  const b = world({ mainVersion: '0.3.31', tags: ['v0.3.30'], merged: [{ number: 7, headRefName: 'release/0.3.31', mergeCommit: { oid: MERGE }, body: '## 說明\n更新說明' }] })
  const rb = run(b)
  assert.equal(rb.status, 'waiting')
  assert.match(rb.text, /讀不到版本 PR 內文的範圍截止點.*不打標籤/)
  assert.equal(b.calls.some(c => c.startsWith('git push')), false)
})

test('#4604 舊內文只有 8 碼截止點：解得開照樣放行，解不開就擋', () => {
  const short = pr({ body: `範圍是 v0.3.30 之後到主線 ${'e'.repeat(8)}。` })
  const a = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }], view: short })
  assert.equal(run(a).status, 'merged')
  const bad = pr({ body: `範圍是 v0.3.30 之後到主線 ${'9'.repeat(8)}。` })
  const b = world({ open: [{ number: 7, headRefName: 'release/0.3.31' }], view: bad })
  const rb = run(b)
  assert.equal(rb.status, 'blocked')
  assert.match(rb.text, /讀不到版本 PR 內文的範圍截止點/)
})

test('#4604 查不到有沒有併入主線（rev-list 失敗）：合併前與打標籤前都擋，不靜默放行', () => {
  const a = world({ mergesLookupFails: true, open: [{ number: 7, headRefName: 'release/0.3.31' }] })
  const ra = run(a)
  assert.equal(ra.status, 'blocked')
  assert.match(ra.text, /查不到版本 PR 分支有沒有併入主線/)
  assert.equal(a.calls.some(c => /pr merge/.test(c)), false)
  const b = world({ mergesLookupFails: true, mainVersion: '0.3.31', tags: ['v0.3.30'], merged: [{ number: 7, headRefName: 'release/0.3.31', mergeCommit: { oid: MERGE } }] })
  const rb = run(b)
  assert.equal(rb.status, 'waiting')
  assert.match(rb.text, /查不到版本分支有沒有併入主線.*不打標籤/)
  assert.equal(b.calls.some(c => c.startsWith('git push')), false)
})
