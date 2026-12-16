import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUTO_RELEASE_EVERY_MS, autoReleaseOnce, autoReleaseRound, checkRollupProblems, mergeBlockers, realTagCheck, tagPlan, versionOfBranch } from '../../../release/release_auto.mjs'
import { COMMIT_PATHS } from '../../../release/release-tag.mjs'
import { parseArgs } from '../../../release/auto_publish.mjs'

const HEAD = 'a'.repeat(40)
const MERGE = 'b'.repeat(40)
const green = [{ __typename: 'CheckRun', name: 'node', status: 'COMPLETED', conclusion: 'SUCCESS' }, { __typename: 'CheckRun', name: 'site', status: 'COMPLETED', conclusion: 'SKIPPED' }]
const pr = (over = {}) => ({ state: 'OPEN', isDraft: false, title: 'release: 0.3.31', headRefName: 'release/0.3.31', headRefOid: HEAD, mergeable: 'MERGEABLE', labels: [], body: '## 說明\n更新說明', files: COMMIT_PATHS.map(path => ({ path })), statusCheckRollup: green, ...over })

test('#3790 版本 PR 條件都齊才放行，少一項就列出原因', () => {
  assert.deepEqual(mergeBlockers(pr()), [])
  const cases = [
    [{ headRefName: 'work/x' }, /不是版本 PR/],
    [{ state: 'CLOSED' }, /不是開著/],
    [{ isDraft: true }, /草稿/],
    [{ title: 'x' }, /標題/],
    [{ mergeable: 'CONFLICTING' }, /不能合併/],
    [{ labels: [{ name: '停發版' }] }, /停發版/],
    [{ body: '### 標題帶內部用語、沒進更新說明的單號\n- x' }, /要人處理/],
    [{ body: '### 合併包有列、但找不到合併紀錄的單號\n#1' }, /要人處理/],
    [{ body: '### 併之前要處理\n- 超過上限' }, /要人處理/],
    [{ files: [{ path: 'app/CHANGELOG.md' }, { path: 'app/ui/a.mjs' }] }, /版本檔與更新說明以外/],
    [{ files: [] }, /讀不到 PR 改了哪些檔/],
    [{ headRefOid: '' }, /最新提交/],
    [{ statusCheckRollup: [] }, /還沒有任何檢查/],
    [{ statusCheckRollup: [...green, { name: 'x', status: 'IN_PROGRESS' }] }, /還在跑/],
    [{ statusCheckRollup: [...green, { name: 'x', status: 'COMPLETED', conclusion: 'FAILURE' }] }, /沒過/],
  ]
  for (const [over, re] of cases) assert.match(mergeBlockers(pr(over)).join('；'), re, JSON.stringify(over).slice(0, 60))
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
function world({ mainVersion = '0.3.30', tags = ['v0.3.30', 'linux-v0.3.30', 'android-v0.3.30'], open = [], view = pr(), merged = [], mergeStatus = 0, pushStatus = 0 } = {}) {
  const calls = []
  const w = { mainVersion, tags: [...tags], merged: [...merged] }
  const git = args => {
    calls.push(['git', ...args].join(' '))
    if (args[0] === 'fetch') return { ...ok, stdout: '' }
    if (args[0] === 'show') return { ...ok, stdout: JSON.stringify({ version: w.mainVersion }) }
    if (args[0] === 'ls-remote') return { ...ok, stdout: w.tags.map(t => `${'c'.repeat(40)}\trefs/tags/${t}`).join('\n') }
    if (args[0] === 'push') { if (!pushStatus) w.tags.push(args[2].split('/').pop()); return { status: pushStatus, stdout: '', stderr: 'denied' } }
    return { ...ok, stdout: '' }
  }
  const gh = args => {
    calls.push(['gh', ...args].join(' '))
    if (args[1] === 'list' && args.includes('merged')) return { ...ok, stdout: JSON.stringify(w.merged) }
    if (args[1] === 'list') return { ...ok, stdout: JSON.stringify(open) }
    if (args[1] === 'view') return { ...ok, stdout: JSON.stringify(view) }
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
