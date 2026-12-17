import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { env, opts } from '../helpers/auto-publish-env.mjs'
import { runDaemon } from '../../../release/auto_publish.mjs'
import { IDENT, versionFiles, withRepo } from '../helpers/release-line-repo.mjs'
import { mergeBackOnce, syncBranchOf, syncTitleOf } from '../../../release/line_merge_back.mjs'
import { COMMIT_PATHS } from '../../../release/release-tag.mjs'

const spawnGit = cwd => args => {
  const r = spawnSync('git', [...IDENT, ...args], { cwd, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

const TAGS = ['v0.3.30', 'android-v0.3.30', 'linux-v0.3.30']

function releaseOnLine({ git, merges, work }, tags = TAGS) {
  git(['checkout', '--quiet', '-b', 'release/0.3.30', merges[4]])
  for (const [file, text] of Object.entries(versionFiles('0.3.30'))) fs.writeFileSync(path.join(work, file), text)
  const log = path.join(work, 'app/CHANGELOG.md')
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace('## ', '## 0.3.30（2026-12-16）\n- 修正：線上的一條\n\n## '))
  git(['commit', '--quiet', '-am', 'release: 0.3.30'])
  for (const t of tags) git(['tag', t])
  git(['push', '--quiet', 'origin', 'release/0.3.30', ...tags])
  git(['checkout', '--quiet', '--detach', 'v0.3.29'])
}

function fakeGh(git, { author = 'bot', mergeable = 'MERGEABLE', conclusion = 'SUCCESS', labels = [] } = {}) {
  const gh = args => {
    gh.calls.push(args)
    const ok = stdout => ({ status: 0, stdout, stderr: '' })
    const patch = () => {
      git(['fetch', '--quiet', 'origin', 'main', gh.branch])
      return git(['diff', '--no-color', `origin/main...origin/${gh.branch}`])
    }
    if (args[1] === 'list') return ok(JSON.stringify(gh.state ? [{ number: 4400, state: gh.state, isCrossRepository: false }] : []))
    if (args[1] === 'create') {
      gh.state = 'OPEN'
      gh.branch = args[args.indexOf('--head') + 1]
      gh.title = args[args.indexOf('--title') + 1]
      return ok('https://github.com/Yooliang/asn/pull/4400\n')
    }
    if (args[1] === 'view') return ok(JSON.stringify({ number: 4400, title: gh.title, isDraft: false, isCrossRepository: false, author: { login: author }, mergeable, headRefOid: git(['rev-parse', `origin/${gh.branch}`]).trim(), labels, files: COMMIT_PATHS.map(p => ({ path: p })), statusCheckRollup: [{ name: 't', status: 'COMPLETED', conclusion }] }))
    if (args[1] === 'diff') return ok(patch())
    if (args[1] === 'merge') { gh.state = 'MERGED'; return ok('') }
    return { status: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` }
  }
  gh.calls = []
  return gh
}

const once = (ctx, gh, extra = {}) => mergeBackOnce({ git: spawnGit(ctx.work), gh, log: () => {}, authors: ['bot'], ...extra })
const merged = gh => gh.calls.some(a => a[1] === 'merge')

test('#4661 合回：三個標籤打在發版線上、主線版號落後，就照最新主線開版號合回的 PR，檢查過了才合併', () => {
  withRepo({}, ctx => {
    releaseOnLine(ctx)
    const gh = fakeGh(ctx.git)
    const first = once(ctx, gh)
    assert.equal(first.status, 'opened', first.text)
    const branch = syncBranchOf('0.3.30')
    ctx.git(['fetch', '--quiet', 'origin', branch])
    assert.equal(ctx.git(['rev-parse', 'FETCH_HEAD^']).trim(), ctx.merges[5])
    for (const [file, text] of Object.entries(versionFiles('0.3.30'))) assert.equal(ctx.git(['show', `FETCH_HEAD:${file}`]), text, file)
    assert.match(ctx.git(['show', 'FETCH_HEAD:app/CHANGELOG.md']), /## 0\.3\.30（2026-12-16）\n- 修正：線上的一條\n\n## 0\.3\.29/)
    assert.equal(gh.title, syncTitleOf('0.3.30'))
    const second = once(ctx, gh)
    assert.equal(second.status, 'merged', second.text)
    assert.ok(merged(gh))
  })
})

test('#4661 合回：標籤沒打齊、或主線版號已經到了，什麼都不做', () => {
  withRepo({}, ctx => {
    releaseOnLine(ctx, TAGS.slice(0, 2))
    const gh = fakeGh(ctx.git)
    assert.equal(once(ctx, gh).status, 'idle')
    assert.equal(gh.calls.length, 0)
  })
  withRepo({ fileVersion: '0.3.30' }, ctx => {
    releaseOnLine({ ...ctx, git: args => (args[0] === 'commit' ? ctx.git([...args, '--allow-empty']) : ctx.git(args)) })
    assert.equal(once(ctx, fakeGh(ctx.git)).status, 'idle')
  })
})

test('#4661 合回：檢查沒過、掛停發版、不是發版帳號開的，都不合併', () => {
  for (const [opts, why] of [[{ conclusion: 'FAILURE' }, /沒過/], [{ labels: [{ name: '停發版' }] }, /停發版/], [{ author: 'someone' }, /不是由發版帳號/]]) {
    withRepo({}, ctx => {
      releaseOnLine(ctx)
      const gh = fakeGh(ctx.git, opts)
      once(ctx, gh)
      const r = once(ctx, gh)
      assert.equal(r.status, 'waiting', r.text)
      assert.match(r.text, why)
      assert.ok(!merged(gh))
    })
  }
})

test('#4661 合回：PR 被人關掉就停下來講，不重開', () => {
  withRepo({}, ctx => {
    releaseOnLine(ctx)
    const gh = fakeGh(ctx.git)
    once(ctx, gh)
    gh.state = 'CLOSED'
    const r = once(ctx, gh)
    assert.equal(r.status, 'blocked', r.text)
    assert.equal(gh.calls.filter(a => a[1] === 'create').length, 1)
  })
})

test('#4661 合回：和主線衝突就照最新主線重做，不強合', () => {
  withRepo({}, ctx => {
    releaseOnLine(ctx)
    const gh = fakeGh(ctx.git, { mergeable: 'CONFLICTING' })
    once(ctx, gh)
    ctx.git(['checkout', '--quiet', 'main'])
    fs.writeFileSync(path.join(ctx.work, 'app/ui/later.mjs'), 'export const later = 1\n')
    ctx.git(['add', '.'])
    ctx.git(['commit', '--quiet', '-m', 'later'])
    ctx.git(['push', '--quiet', 'origin', 'main'])
    const main = ctx.git(['rev-parse', 'HEAD']).trim()
    ctx.git(['checkout', '--quiet', '--detach', 'v0.3.29'])
    const r = once(ctx, gh)
    assert.equal(r.status, 'redone', r.text)
    ctx.git(['fetch', '--quiet', 'origin', syncBranchOf('0.3.30')])
    assert.equal(ctx.git(['rev-parse', 'FETCH_HEAD^']).trim(), main)
    assert.ok(!merged(gh))
  })
})

test('#4661 合回：前一版的合回沒進主線就發了下一版，兩段更新說明一起補回，檢查過得了也合得了', () => {
  withRepo({}, ctx => {
    releaseOnLine(ctx)
    const first = fakeGh(ctx.git)
    once(ctx, first)
    first.state = 'CLOSED'
    ctx.git(['checkout', '--quiet', '--detach', 'v0.3.30'])
    for (const [file, text] of Object.entries(versionFiles('0.3.31'))) fs.writeFileSync(path.join(ctx.work, file), text)
    const log = path.join(ctx.work, 'app/CHANGELOG.md')
    fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace('## ', '## 0.3.31（2026-12-17）\n- 修正：下一版的一條\n\n## '))
    ctx.git(['commit', '--quiet', '-am', 'release: 0.3.31'])
    const tags = ['v0.3.31', 'android-v0.3.31', 'linux-v0.3.31']
    for (const t of tags) ctx.git(['tag', t])
    ctx.git(['push', '--quiet', 'origin', ...tags])
    ctx.git(['checkout', '--quiet', '--detach', 'v0.3.29'])
    const gh = fakeGh(ctx.git)
    assert.equal(once(ctx, gh).status, 'opened')
    ctx.git(['fetch', '--quiet', 'origin', syncBranchOf('0.3.31')])
    assert.match(ctx.git(['show', 'FETCH_HEAD:app/CHANGELOG.md']), /## 0\.3\.31（2026-12-17）\n- 修正：下一版的一條\n\n## 0\.3\.30（2026-12-16）\n- 修正：線上的一條\n\n## 0\.3\.29/)
    const r = once(ctx, gh)
    assert.equal(r.status, 'merged', r.text)
  })
})

test('#4661 合回：分支上被多改了版本行以外的內容就不合併', () => {
  withRepo({}, ctx => {
    releaseOnLine(ctx)
    const gh = fakeGh(ctx.git)
    once(ctx, gh)
    const branch = syncBranchOf('0.3.30')
    ctx.git(['fetch', '--quiet', 'origin', branch])
    ctx.git(['checkout', '--quiet', '--detach', 'FETCH_HEAD'])
    fs.appendFileSync(path.join(ctx.work, 'app/package.json'), '{"extra": true}\n')
    ctx.git(['commit', '--quiet', '-am', 'extra'])
    ctx.git(['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`])
    ctx.git(['checkout', '--quiet', '--detach', 'v0.3.29'])
    const r = once(ctx, gh)
    assert.equal(r.status, 'waiting', r.text)
    assert.match(r.text, /app\/package\.json 改的不只是版本那一行/)
    assert.ok(!merged(gh))
  })
})

test('#4661 合回：合併時鎖定檢查過的那個提交', () => {
  withRepo({}, ctx => {
    releaseOnLine(ctx)
    const gh = fakeGh(ctx.git)
    once(ctx, gh)
    once(ctx, gh)
    const args = gh.calls.find(a => a[1] === 'merge')
    ctx.git(['fetch', '--quiet', 'origin', syncBranchOf('0.3.30')])
    assert.equal(args[args.indexOf('--match-head-commit') + 1], ctx.git(['rev-parse', 'FETCH_HEAD']).trim())
  })
})

test('#4661 常駐程式開自動發版跑一輪，走的是發版線那一套：版號會合回主線', async () => {
  await withRepo({}, async ctx => {
    releaseOnLine(ctx)
    const gh = fakeGh(ctx.git)
    const e = env()
    e.deps.git = spawnGit(ctx.work)
    e.deps.gh = gh
    await runDaemon({ ...opts, interval: 120, once: false, autoRelease: true }, e.deps, { proc: new EventEmitter(), rounds: 1, sleep: async () => {} })
    const made = gh.calls.find(a => a[1] === 'create')
    assert.ok(made, '沒有開版號合回的 PR')
    assert.equal(made[made.indexOf('--head') + 1], syncBranchOf('0.3.30'))
  })
})

function skippedLine({ git, merges, work }, handWritten) {
  git(['checkout', '--quiet', '-b', 'release/0.3.31', merges[4]])
  for (const [file, text] of Object.entries(versionFiles('0.3.31'))) fs.writeFileSync(path.join(work, file), text)
  const log = path.join(work, 'app/CHANGELOG.md')
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace('## ', '## 0.3.31（2026-12-17）\n- 修正：線上的一條\n\n## 0.3.30（2026-12-17）\n- 這一版沒有上架，內容併入 0.3.31\n\n## '))
  git(['commit', '--quiet', '-am', 'release: 0.3.31'])
  const tags = ['v0.3.31', 'android-v0.3.31', 'linux-v0.3.31']
  for (const t of tags) git(['tag', t])
  git(['push', '--quiet', 'origin', 'release/0.3.31', ...tags])
  git(['checkout', '--quiet', '--detach', 'origin/main'])
  if (handWritten) {
    fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace('## ', handWritten === 'same' ? '## 0.3.30（2026-12-17）\n- 這一版沒有上架，內容併入 0.3.31\n\n## ' : '## 0.3.30（2026-12-16）\n- 修正：人手補的那一段\n\n## '))
    git(['commit', '--quiet', '-am', '手補 0.3.30'])
    git(['push', '--quiet', 'origin', 'HEAD:main'])
  }
}

test('#4661 合回：發版線跳過的版號補了一段，合回主線時一起帶回，順序由新到舊、不少段', () => {
  withRepo({}, ctx => {
    skippedLine(ctx, false)
    const gh = fakeGh(ctx.git)
    assert.equal(once(ctx, gh).status, 'opened')
    ctx.git(['fetch', '--quiet', 'origin', syncBranchOf('0.3.31')])
    const text = ctx.git(['show', 'FETCH_HEAD:app/CHANGELOG.md'])
    assert.match(text, /## 0\.3\.31（2026-12-17）\n- 修正：線上的一條\n\n## 0\.3\.30（2026-12-17）\n- 這一版沒有上架，內容併入 0\.3\.31\n\n## 0\.3\.29/)
    assert.equal(text.match(/## 0\.3\.30（/g).length, 1)
  })
})

test('#4661 合回：主線手補過跳過的那一段，內容和標籤相同就照常開、不重複；不同就停下來講，不蓋掉', () => {
  withRepo({}, ctx => {
    skippedLine(ctx, 'same')
    const gh = fakeGh(ctx.git)
    assert.equal(once(ctx, gh).status, 'opened')
    ctx.git(['fetch', '--quiet', 'origin', syncBranchOf('0.3.31')])
    const text = ctx.git(['show', 'FETCH_HEAD:app/CHANGELOG.md'])
    assert.equal(text.match(/## 0\.3\.30（/g).length, 1)
    assert.match(text, /## 0\.3\.31（2026-12-17）\n- 修正：線上的一條\n\n## 0\.3\.30（2026-12-17）\n- 這一版沒有上架/)
  })
  withRepo({}, ctx => {
    skippedLine(ctx, true)
    const gh = fakeGh(ctx.git)
    const r = once(ctx, gh)
    assert.equal(r.status, 'error', r.text)
    assert.match(r.text, /0\.3\.30.*被人改過.*不一樣/)
    assert.ok(!gh.calls.some(a => a[1] === 'create'))
  })
})
