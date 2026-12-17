import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { IDENT, withRepo } from '../helpers/release-line-repo.mjs'
import { mergeBackOnce, syncBranchOf } from '../../../release/line_merge_back.mjs'
import { changelogProblems } from '../../../release/release_auto.mjs'
import { writeRelease } from '../../../release/release_pr.mjs'
import { addChangelogSection } from '../../../app/ui/lib/update/changelog.mjs'
import { COMMIT_PATHS, SKIPPED_NOTE } from '../../../release/release-tag.mjs'

const spawnGit = cwd => args => {
  const r = spawnSync('git', [...IDENT, ...args], { cwd, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

const TAGS = ['v0.3.31', 'android-v0.3.31', 'linux-v0.3.31']
const ORIGINAL = '## 0.3.30（2026-12-15）\n- 修正：主線上的原文\n\n'

function fakeGh(git) {
  const gh = args => {
    gh.calls.push(args)
    const ok = stdout => ({ status: 0, stdout, stderr: '' })
    if (args[1] === 'list') return ok(JSON.stringify(gh.state ? [{ number: 4400, state: gh.state, isCrossRepository: false }] : []))
    if (args[1] === 'create') {
      gh.state = 'OPEN'
      gh.branch = args[args.indexOf('--head') + 1]
      gh.title = args[args.indexOf('--title') + 1]
      return ok('https://github.com/Yooliang/asn/pull/4400\n')
    }
    if (args[1] === 'view') return ok(JSON.stringify({ number: 4400, title: gh.title, isDraft: false, isCrossRepository: false, author: { login: 'bot' }, mergeable: 'MERGEABLE', headRefOid: git(['rev-parse', `origin/${gh.branch}`]).trim(), labels: [], files: COMMIT_PATHS.map(p => ({ path: p })), statusCheckRollup: [{ name: 't', status: 'COMPLETED', conclusion: 'SUCCESS' }] }))
    if (args[1] === 'diff') {
      git(['fetch', '--quiet', 'origin', 'main', gh.branch])
      return ok(git(['diff', '--no-color', `origin/main...origin/${gh.branch}`]))
    }
    if (args[1] === 'merge') { gh.state = 'MERGED'; return ok('') }
    return { status: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` }
  }
  gh.calls = []
  return gh
}

function mainWithOriginal({ git, work }) {
  git(['checkout', '--quiet', '-B', 'main', 'origin/main'])
  const log = path.join(work, 'app/CHANGELOG.md')
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace('## ', `${ORIGINAL}## `))
  fs.writeFileSync(path.join(work, 'app/ui/g-main.mjs'), 'export const n = 0\n')
  git(['add', '.'])
  git(['commit', '--quiet', '-m', '主線上有 0.3.30 的原文'])
  git(['push', '--quiet', 'origin', 'main'])
}

function abandonedLine({ git, work }) {
  const start = git(['rev-parse', 'HEAD']).trim()
  git(['checkout', '--quiet', '-b', 'release/0.3.31', start])
  const base = git(['show', 'v0.3.29:app/CHANGELOG.md'])
  writeRelease(work, { version: '0.3.31', date: '2026-12-17', lines: ['修正：線上的一條'], base, published: '0.3.29' })
  git(['commit', '--quiet', '-am', 'release: 0.3.31'])
  for (const t of TAGS) git(['tag', t])
  git(['push', '--quiet', 'origin', 'release/0.3.31', ...TAGS])
  git(['checkout', '--quiet', '--detach', 'origin/main'])
}

const once = (ctx, gh) => mergeBackOnce({ git: spawnGit(ctx.work), gh, log: () => {}, authors: ['bot'] })

test('#4661 整段：有被放棄的版號→開線→改寫→打標籤→合回→主線與標籤一致，下一版的檢查放行', () => {
  withRepo({ packs: 6 }, ctx => {
    mainWithOriginal(ctx)
    abandonedLine(ctx)
    const tagText = ctx.git(['show', 'v0.3.31:app/CHANGELOG.md'])
    assert.ok(tagText.includes(SKIPPED_NOTE('0.3.31')))
    const gh = fakeGh(ctx.git)
    const opened = once(ctx, gh)
    assert.equal(opened.status, 'opened', opened.text)
    ctx.git(['fetch', '--quiet', 'origin', syncBranchOf('0.3.31')])
    assert.equal(ctx.git(['show', 'FETCH_HEAD:app/CHANGELOG.md']), tagText)
    const done = once(ctx, gh)
    assert.equal(done.status, 'merged', done.text)
    ctx.git(['push', '--quiet', 'origin', `origin/${syncBranchOf('0.3.31')}:refs/heads/main`])
    ctx.git(['fetch', '--quiet', 'origin', 'main'])
    const mainText = ctx.git(['show', 'origin/main:app/CHANGELOG.md'])
    assert.equal(mainText, tagText)
    assert.doesNotMatch(mainText, /主線上的原文/)
    const next = addChangelogSection(mainText, { version: '0.3.32', date: '2026-12-18', notes: '修正：下一版的一條' })
    assert.deepEqual(changelogProblems({ base: tagText, tip: next, version: '0.3.32', published: '0.3.31' }), [])
  })
})

test('#4661 合回：主線在發版線開出之後自己改過被放棄版號的那段，停下來講、不蓋掉', () => {
  withRepo({ packs: 6 }, ctx => {
    mainWithOriginal(ctx)
    abandonedLine(ctx)
    ctx.git(['checkout', '--quiet', '-B', 'main', 'origin/main'])
    const log = path.join(ctx.work, 'app/CHANGELOG.md')
    fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace('主線上的原文', '有人又改了一次'))
    ctx.git(['commit', '--quiet', '-am', '主線自己動過 0.3.30'])
    ctx.git(['push', '--quiet', 'origin', 'main'])
    ctx.git(['checkout', '--quiet', '--detach', 'origin/main'])
    const gh = fakeGh(ctx.git)
    const r = once(ctx, gh)
    assert.equal(r.status, 'error', r.text)
    assert.match(r.text, /被人改過/)
    assert.ok(!gh.calls.some(a => a[1] === 'create'))
  })
})

test('#4661 合回：版號合回的 PR 只加了新的一段、沒帶「沒有上架」的改寫，不合併', () => {
  withRepo({ packs: 6 }, ctx => {
    mainWithOriginal(ctx)
    abandonedLine(ctx)
    const gh = fakeGh(ctx.git)
    assert.equal(once(ctx, gh).status, 'opened')
    const branch = syncBranchOf('0.3.31')
    ctx.git(['fetch', '--quiet', 'origin', branch])
    ctx.git(['checkout', '--quiet', '-B', 'tamper', 'FETCH_HEAD'])
    const log = path.join(ctx.work, 'app/CHANGELOG.md')
    fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace(`## 0.3.30（2026-12-17）\n- ${SKIPPED_NOTE('0.3.31')}\n\n`, ORIGINAL))
    ctx.git(['commit', '--quiet', '-am', '只加新的一段'])
    ctx.git(['push', '--quiet', '--force', 'origin', `tamper:refs/heads/${branch}`])
    ctx.git(['checkout', '--quiet', '--detach', 'origin/main'])
    const r = once(ctx, gh)
    assert.equal(r.status, 'waiting', r.text)
    assert.match(r.text, /更新說明和標籤上的不一致/)
    assert.ok(!gh.calls.some(a => a[1] === 'merge'))
  })
})

test('#4661 合回：主線在發版線開出之後改了沒被放棄的舊段落，也停下來講', () => {
  withRepo({ packs: 6 }, ctx => {
    mainWithOriginal(ctx)
    abandonedLine(ctx)
    ctx.git(['checkout', '--quiet', '-B', 'main', 'origin/main'])
    const log = path.join(ctx.work, 'app/CHANGELOG.md')
    fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace('- 改善：舊的一條', '- 改善：被改過的一條'))
    ctx.git(['commit', '--quiet', '-am', '主線改了 0.3.29'])
    ctx.git(['push', '--quiet', 'origin', 'main'])
    ctx.git(['checkout', '--quiet', '--detach', 'origin/main'])
    const gh = fakeGh(ctx.git)
    const r = once(ctx, gh)
    assert.equal(r.status, 'error', r.text)
    assert.match(r.text, /0\.3\.29.*被人改過/)
    assert.ok(!gh.calls.some(a => a[1] === 'create'))
  })
})
