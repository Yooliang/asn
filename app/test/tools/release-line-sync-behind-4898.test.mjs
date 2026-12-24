import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { IDENT, versionFiles, withRepo } from '../helpers/release-line-repo.mjs'
import { REDO_NOTICE_EVERY, mergeBackOnce, syncBranchOf } from '../../../release/line_merge_back.mjs'
import { releaseOnce } from '../../../release/release_round.mjs'
import { AUTO_RELEASE_EVERY_MS, autoReleaseRound } from '../../../release/release_auto.mjs'
import { COMMIT_PATHS } from '../../../release/release-tag.mjs'
import { RIDE_LABEL, rideNote } from '../../../site_console/collector/pack-rule.mjs'

const spawnGit = cwd => args => {
  const r = spawnSync('git', [...IDENT, ...args], { cwd, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

const TAGS = ['v0.3.30', 'android-v0.3.30', 'linux-v0.3.30']

function releaseOnLine({ git, merges, work }) {
  git(['checkout', '--quiet', '-b', 'release/0.3.30', merges[4]])
  for (const [file, text] of Object.entries(versionFiles('0.3.30'))) fs.writeFileSync(path.join(work, file), text)
  const log = path.join(work, 'app/CHANGELOG.md')
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace('## ', '## 0.3.30（2026-12-16）\n- 修正：線上的一條\n\n## '))
  git(['commit', '--quiet', '-am', 'release: 0.3.30'])
  for (const t of TAGS) git(['tag', t])
  git(['push', '--quiet', 'origin', 'release/0.3.30', ...TAGS])
  git(['checkout', '--quiet', '--detach', 'v0.3.29'])
}

function mainMovesOn({ git, work }, name = 'later') {
  const other = fs.mkdtempSync(path.join(path.dirname(work), 'other-'))
  const elsewhere = spawnGit(other)
  assert.equal(elsewhere(['clone', '--quiet', git(['remote', 'get-url', 'origin']).trim(), '.']).status, 0)
  fs.writeFileSync(path.join(other, `app/ui/${name}.mjs`), `export const ${name} = 1\n`)
  elsewhere(['add', '.'])
  elsewhere(['commit', '--quiet', '-m', name])
  assert.equal(elsewhere(['push', '--quiet', 'origin', 'main']).status, 0)
  return elsewhere(['rev-parse', 'HEAD']).stdout.trim()
}

function fakeGh(remote, { author = 'bot', forced = 0, isDraft = false, labels = [], packs = [], checks = 'SUCCESS' } = {}) {
  const at = spawnGit(remote)
  const read = args => {
    const r = at(args)
    if (r.status !== 0) throw new Error(`遠端讀不到：${args.join(' ')}：${r.stderr}`)
    return r.stdout
  }
  const head = () => read(['rev-parse', `refs/heads/${gh.branch}`]).trim()
  const gh = args => {
    gh.calls.push(args)
    const ok = stdout => ({ status: 0, stdout, stderr: '' })
    if (args[1] === 'list' && !args.includes('--head')) return ok(JSON.stringify(gh.packs))
    if (args[0] === 'api' && /\/issues\/4400\/labels$/.test(args[3])) {
      gh.labels = [...gh.labels, { name: args.at(-1).replace('labels[]=', '') }]
      return ok('[]')
    }
    if (args[0] === 'api' && /\/issues\/4400\/comments$/.test(args[3])) {
      gh.comments = [...gh.comments, { author: { login: author }, body: args.at(-1).replace('body=', '') }]
      return ok('{}')
    }
    if (args[1] === 'list') return ok(JSON.stringify(gh.state ? [{ number: 4400, state: gh.state, isCrossRepository: false }] : []))
    if (args[1] === 'create') {
      gh.state = 'OPEN'
      gh.branch = args[args.indexOf('--head') + 1]
      gh.title = args[args.indexOf('--title') + 1]
      return ok('https://github.com/Yooliang/asn/pull/4400\n')
    }
    if (args[1] === 'view') return ok(JSON.stringify({ number: 4400, title: gh.title, isDraft, isCrossRepository: false, author: { login: author }, mergeable: 'MERGEABLE', headRefOid: head(), labels: gh.labels, comments: gh.comments, files: COMMIT_PATHS.map(p => ({ path: p })), statusCheckRollup: [{ name: 't', status: 'COMPLETED', conclusion: checks }] }))
    if (args[1] === 'diff') return ok(read(['diff', '--no-color', `refs/heads/main...refs/heads/${gh.branch}`]))
    if (args[0] === 'api' && /\/issues\/4400\/events/.test(args.join(' '))) return gh.eventsFail ? { status: 1, stdout: '', stderr: 'HTTP 502' } : gh.eventsText !== undefined ? ok(gh.eventsText) : ok(gh.forced > 2 ? `2\n${gh.forced - 2}\n` : `${gh.forced}\n`)
    if (args[1] === 'merge') {
      if (at(['merge-base', '--is-ancestor', 'refs/heads/main', head()]).status !== 0) return { status: 1, stdout: '', stderr: 'GraphQL: Head branch is out of date. Review and try the merge again. (mergePullRequest)' }
      gh.state = 'MERGED'
      return ok('')
    }
    return { status: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` }
  }
  gh.calls = []
  gh.labels = labels
  gh.comments = []
  gh.packs = packs
  gh.forced = forced
  return gh
}

const setup = (ctx, opts) => {
  releaseOnLine(ctx)
  const gh = fakeGh(path.join(ctx.dir, 'origin.git'), opts)
  assert.equal(once(ctx, gh).status, 'opened')
  return gh
}
const once = (ctx, gh, extra = {}) => mergeBackOnce({ git: spawnGit(ctx.work), gh, log: () => {}, authors: ['bot'], ...extra })
const merged = gh => gh.state === 'MERGED'
const parentOfSync = ctx => {
  ctx.git(['fetch', '--quiet', 'origin', syncBranchOf('0.3.30')])
  return ctx.git(['rev-parse', 'FETCH_HEAD^']).trim()
}

test('#4898 合回 PR 落後主線（不衝突）：照最新主線重做、這一輪不合，下一輪檢查全綠才合', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx)
    const main = mainMovesOn(ctx)
    const r = once(ctx, gh)
    assert.equal(r.status, 'redone', r.text)
    assert.match(r.text, /^版號合回的 PR #4400 落後主線，已照最新主線重做，等檢查全綠再合$/)
    assert.equal(r.notice, undefined)
    assert.equal(parentOfSync(ctx), main)
    assert.ok(!merged(gh))
    ctx.git(['fetch', '--quiet', 'origin', syncBranchOf('0.3.30')])
    for (const [file, text] of Object.entries(versionFiles('0.3.30'))) assert.equal(ctx.git(['show', `FETCH_HEAD:${file}`]), text, file)
    assert.equal(ctx.git(['show', 'FETCH_HEAD:app/ui/later.mjs']), 'export const later = 1\n')
    const next = once(ctx, gh)
    assert.equal(next.status, 'merged', next.text)
  })
})

test('#4898 合回 PR 沒落後就不重做、直接合，也不去數重做次數', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx)
    const before = parentOfSync(ctx)
    const r = once(ctx, gh)
    assert.equal(r.status, 'merged', r.text)
    assert.equal(parentOfSync(ctx), before)
    assert.ok(!gh.calls.some(a => a[0] === 'api'))
  })
})

test('#4898 連續落後：重做到第 3、6 次才在結果帶通知，第 1、2、4 次不帶', () => {
  assert.equal(REDO_NOTICE_EVERY, 3)
  for (const [forced, notify] of [[0, false], [1, false], [2, true], [3, false], [5, true]]) {
    withRepo({}, ctx => {
      const gh = setup(ctx, { forced })
      mainMovesOn(ctx)
      const r = once(ctx, gh)
      assert.equal(r.status, 'redone', r.text)
      if (notify) assert.equal(r.notice, `版號合回的 PR #4400 已照最新主線重做 ${forced + 1} 次，每次檢查還沒跑完主線又往前，還沒合進去，要人看一下（例如先停一下合併包，讓它合進去）`)
      else assert.equal(r.notice, undefined, `已重做 ${forced} 次`)
      const api = gh.calls.find(a => a[0] === 'api')
      assert.deepEqual(api.slice(0, 3), ['api', '--paginate', 'repos/Yooliang/asn/issues/4400/events?per_page=100'])
      assert.match(api[api.indexOf('--jq') + 1], /head_ref_force_pushed/)
    })
  }
})

test('#4898 連續落後的通知經 releaseOnce 一路帶到常駐程式，同一輪別的步驟出錯也不會被蓋掉，在群組用「自動發版卡住了」講一次', () => {
  withRepo({}, ctx => {
    const pr = setup(ctx, { forced: 2 })
    mainMovesOn(ctx)
    const gh = args => (args[1] === 'list' && args.includes('number,headRefName,isCrossRepository,title') ? { status: 1, stdout: '', stderr: '發版線那一步查不到' } : pr(args))
    const posts = []
    const deps = { git: spawnGit(ctx.work), gh, log: () => {}, now: () => AUTO_RELEASE_EVERY_MS }
    const r = autoReleaseRound({}, deps, t => posts.push(t), { run: o => releaseOnce({ ...o, authors: ['bot'], tagCheck: () => ({ ok: true }) }) })
    assert.equal(r.status, 'error', r.text)
    assert.match(r.text, /版號合回的 PR #4400 落後主線，已照最新主線重做/)
    assert.match(r.text, /發版線那一步查不到/)
    assert.deepEqual(posts.filter(t => t.startsWith('自動發版卡住了')), ['自動發版卡住了：版號合回的 PR #4400 已照最新主線重做 3 次，每次檢查還沒跑完主線又往前，還沒合進去，要人看一下（例如先停一下合併包，讓它合進去）'])
  })
})

test('#4898 落後時照最新主線重做失敗：回「出錯」並講明是落後重做失敗，常駐程式在群組講', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx)
    mainMovesOn(ctx)
    const real = spawnGit(ctx.work)
    const git = args => (args.includes('push') ? { status: 1, stdout: '', stderr: 'remote: 拒絕推送' } : real(args))
    const logs = []
    const r = mergeBackOnce({ git, gh, log: t => logs.push(t), authors: ['bot'] })
    assert.equal(r.status, 'error', r.text)
    assert.match(r.text, /^版號合回的 PR #4400 落後主線，照最新主線重做失敗：git push失敗：remote: 拒絕推送/)
    assert.ok(logs.some(t => t === r.text))
    assert.ok(!merged(gh))
    const posts = []
    autoReleaseRound({}, { git, gh, log: () => {}, now: () => AUTO_RELEASE_EVERY_MS * 50 }, t => posts.push(t), { run: () => r })
    assert.deepEqual(posts, [`自動發版出錯，之後會再試：${r.text}`])
  })
})

test('#4898 數不到重做次數就不重做，回「出錯」', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx)
    const before = parentOfSync(ctx)
    mainMovesOn(ctx)
    gh.eventsFail = true
    const r = once(ctx, gh)
    assert.equal(r.status, 'error', r.text)
    assert.match(r.text, /數 #4400 重做過幾次失敗：HTTP 502/)
    assert.equal(parentOfSync(ctx), before)
  })
})

test('#4898 重做次數讀回來不是數字就回「出錯」，不重做、不推、不合', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx)
    const before = parentOfSync(ctx)
    const headBefore = ctx.git(['ls-remote', 'origin', syncBranchOf('0.3.30')]).trim()
    mainMovesOn(ctx)
    gh.eventsText = 'abc\n'
    const r = once(ctx, gh)
    assert.equal(r.status, 'error', r.text)
    assert.match(r.text, /數 #4400 重做過幾次失敗：讀到「abc」/)
    assert.equal(ctx.git(['ls-remote', 'origin', syncBranchOf('0.3.30')]).trim(), headBefore)
    assert.equal(parentOfSync(ctx), before)
    assert.equal(merged(gh), false)
  })
})

test('#4898 PR 是草稿或掛了「停發版」，落後也不重做，回「等」並講原因', () => {
  for (const [opts, why] of [[{ isDraft: true }, 'PR 是草稿'], [{ labels: [{ name: '停發版' }] }, '掛了「停發版」']]) {
    withRepo({}, ctx => {
      const gh = setup(ctx, opts)
      const before = parentOfSync(ctx)
      mainMovesOn(ctx)
      const r = once(ctx, gh)
      assert.equal(r.status, 'waiting', r.text)
      assert.equal(r.text, `版號合回的 PR #4400 落後主線，但${why}，先不重做`)
      assert.equal(parentOfSync(ctx), before)
      assert.ok(!gh.calls.some(a => a[0] === 'api'))
    })
  }
})

test('#4898 不是發版帳號開的 PR 落後就停下來講，不推；只報告模式回「會重做」也不推', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx, { author: 'someone' })
    const before = parentOfSync(ctx)
    mainMovesOn(ctx)
    const r = once(ctx, gh)
    assert.equal(r.status, 'blocked', r.text)
    assert.equal(r.text, '版號合回的 PR #4400 落後主線，而且不是發版帳號開的，要人處理')
    assert.equal(parentOfSync(ctx), before)
  })
  withRepo({}, ctx => {
    const gh = setup(ctx)
    const before = parentOfSync(ctx)
    mainMovesOn(ctx)
    const r = once(ctx, gh, { dryRun: true })
    assert.equal(r.status, 'would-redo', r.text)
    assert.equal(r.text, '版號合回的 PR #4400 落後主線（只報告）')
    assert.equal(parentOfSync(ctx), before)
    assert.ok(!gh.calls.some(a => a[0] === 'api'))
  })
})

test('#4898 同一輪合了回主線又跑一次合回，兩次帶出同一則落後通知只貼一次', () => {
  const posts = []
  const notice = '版號合回的 PR #4400 已照最新主線重做 3 次，每次檢查還沒跑完主線又往前，還沒合進去，要人看一下（例如先停一下合併包，讓它合進去）'
  const result = { status: 'merged', number: 7, text: '版號 0.3.30 已合回主線', notice }
  autoReleaseRound({}, { git: () => {}, gh: () => {}, log: () => {}, now: () => AUTO_RELEASE_EVERY_MS }, t => posts.push(t), { run: () => result })
  assert.deepEqual(posts.filter(t => t.startsWith('自動發版卡住了')), [`自動發版卡住了：${notice}`])
})

test('#4898 合回分支的頭只在遠端、本機沒有那個提交，照樣認得出落後並照最新主線重做', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx)
    const main = mainMovesOn(ctx)
    const sync = syncBranchOf('0.3.30')
    ctx.git(['update-ref', '-d', `refs/remotes/origin/${sync}`])
    ctx.git(['reflog', 'expire', '--expire=now', '--all'])
    ctx.git(['gc', '--quiet', '--prune=now'])
    const remoteHead = spawnGit(path.join(ctx.dir, 'origin.git'))(['rev-parse', `refs/heads/${sync}`]).stdout.trim()
    assert.notEqual(spawnGit(ctx.work)(['cat-file', '-e', remoteHead]).status, 0, '前提：本機不該有合回分支的頭')
    const r = once(ctx, gh)
    assert.equal(r.status, 'redone', r.text)
    assert.equal(parentOfSync(ctx), main)
  })
})

test('#4898 查不出落後（merge-base 出錯）就回「出錯」，不當成沒落後，也不推、不合', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx)
    const before = parentOfSync(ctx)
    mainMovesOn(ctx)
    const real = spawnGit(ctx.work)
    const pushes = []
    const git = args => {
      if (args[0] === 'merge-base') return { status: 128, stdout: '', stderr: 'fatal: Not a valid commit name' }
      if (args.includes('push')) pushes.push(args)
      return real(args)
    }
    const r = mergeBackOnce({ git, gh, log: () => {}, authors: ['bot'] })
    assert.equal(r.status, 'error', r.text)
    assert.match(r.text, /git merge-base失敗：fatal: Not a valid commit name/)
    assert.deepEqual(pushes, [])
    assert.ok(!merged(gh))
    assert.equal(parentOfSync(ctx), before)
  })
})

const PACK = { number: 3701, headRefName: 'pack/auto-20261212-200000', isCrossRepository: false }
const ride = [{ name: RIDE_LABEL }]
const labelCalls = gh => gh.calls.filter(a => a[0] === 'api' && /\/labels$/.test(a[3] ?? ''))
const noteCalls = gh => gh.calls.filter(a => a[0] === 'api' && /\/comments$/.test(a[3] ?? '')).map(a => a.at(-1))

test('#7160 合併包開著、版號那張條件都齊：不自己合，貼「搭合併包」；下一輪不重貼', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx, { packs: [PACK] })
    const r = once(ctx, gh)
    assert.equal(r.status, 'riding', r.text)
    assert.equal(r.text, '版號合回的 PR #4400 條件都齊了，合併包 #3701 開著，不自己合，貼上「搭合併包」搭下一包進主線')
    assert.deepEqual(labelCalls(gh), [['api', '--method', 'POST', 'repos/Yooliang/asn/issues/4400/labels', '-f', 'labels[]=搭合併包']])
    const head = ctx.git(['ls-remote', 'origin', syncBranchOf('0.3.30')]).split('\t')[0]
    assert.deepEqual(noteCalls(gh), [`body=${rideNote(head)}`])
    assert.ok(gh.calls.findIndex(a => /\/comments$/.test(a[3] ?? '')) < gh.calls.findIndex(a => /\/labels$/.test(a[3] ?? '')), '先寫下查過的版本，再貼標籤')
    assert.equal(once(ctx, gh).status, 'riding')
    assert.deepEqual([labelCalls(gh).length, noteCalls(gh).length], [1, 1])
    assert.ok(!merged(gh))
  })
})

test('#7160 落後主線但合併包開著、或已經貼了標籤：不重做，檢查不用重跑', () => {
  for (const opts of [{ packs: [PACK] }, { labels: ride }]) {
    withRepo({}, ctx => {
      const gh = setup(ctx, opts)
      const before = parentOfSync(ctx)
      mainMovesOn(ctx)
      const r = once(ctx, gh)
      assert.equal(r.status, 'riding', r.text)
      assert.equal(parentOfSync(ctx), before)
      assert.ok(!merged(gh))
    })
  }
})

test('#7160 沒有合併包也沒貼標籤：照舊，沒落後就自己合、落後就重做；別人倉庫的 pack 分支不算', () => {
  const fork = { ...PACK, isCrossRepository: true }
  const line = { ...PACK, headRefName: 'release/0.3.30' }
  withRepo({}, ctx => {
    const gh = setup(ctx, { packs: [fork, line] })
    mainMovesOn(ctx)
    assert.equal(once(ctx, gh).status, 'redone')
    assert.equal(once(ctx, gh).status, 'merged')
  })
})

test('#7160 合併包開著但檢查沒過：不貼標籤，講原因', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx, { packs: [PACK], checks: 'FAILURE' })
    const r = once(ctx, gh)
    assert.equal(r.status, 'waiting', r.text)
    assert.equal(labelCalls(gh).length, 0)
  })
})

test('#7160 落後期間主線的更新說明檔開頭被改過：照舊重做，不拿舊的去搭', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx, { packs: [PACK], labels: ride })
    const other = fs.mkdtempSync(path.join(ctx.dir, 'other-'))
    const elsewhere = spawnGit(other)
    elsewhere(['clone', '--quiet', path.join(ctx.dir, 'origin.git'), '.'])
    const log = path.join(other, 'app/CHANGELOG.md')
    fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace('# 版本記錄\n', '# 版本記錄\n\n開頭多一句說明。\n'))
    elsewhere(['commit', '--quiet', '-am', 'log'])
    assert.equal(elsewhere(['push', '--quiet', 'origin', 'main']).status, 0)
    const r = once(ctx, gh)
    assert.equal(r.status, 'redone', r.text)
  })
})

test('#7160 查不到開著的 PR 清單、或清單可能沒讀完：回出錯，不合也不重做', () => {
  for (const packs of [null, Array.from({ length: 1000 }, (_, i) => ({ ...PACK, number: i, headRefName: `work/${i}` }))]) {
    withRepo({}, ctx => {
      const gh = setup(ctx, { packs: packs ?? [] })
      const before = parentOfSync(ctx)
      const broken = args => (packs === null && args[1] === 'list' && !args.includes('--head') ? { status: 1, stdout: '', stderr: 'HTTP 502' } : gh(args))
      const r = mergeBackOnce({ git: spawnGit(ctx.work), gh: broken, log: () => {}, authors: ['bot'] })
      assert.equal(r.status, 'error', r.text)
      assert.ok(!merged(gh))
      assert.equal(parentOfSync(ctx), before)
    })
  }
})

test('#7160 只報告模式：講會搭包，不貼標籤', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx, { packs: [PACK] })
    const r = once(ctx, gh, { dryRun: true })
    assert.equal(r.status, 'would-ride', r.text)
    assert.equal(labelCalls(gh).length, 0)
  })
})

test('#7160 等著搭包不算卡住：連續很多輪也不在群組講', () => {
  withRepo({}, ctx => {
    const gh = setup(ctx, { packs: [PACK], labels: ride })
    const posts = []
    const deps = { git: spawnGit(ctx.work), gh, log: () => {}, now: () => (deps.t += AUTO_RELEASE_EVERY_MS), t: 0 }
    for (let i = 0; i < 12; i++) assert.equal(autoReleaseRound({}, deps, t => posts.push(t), { run: () => once(ctx, gh) }).status, 'riding')
    assert.deepEqual(posts, [])
  })
})

test('#7160 貼標籤後版號那張換了版本、或「查過」是別人寫的：對新版本重寫一次，標籤不重貼', () => {
  for (const login of ['bot', 'someone']) {
    withRepo({}, ctx => {
      const gh = setup(ctx, { packs: [PACK], labels: ride })
      const head = ctx.git(['ls-remote', 'origin', syncBranchOf('0.3.30')]).split('\t')[0]
      gh.comments = [{ author: { login }, body: rideNote(login === 'bot' ? 'a'.repeat(40) : head) }]
      assert.equal(once(ctx, gh).status, 'riding')
      assert.deepEqual(noteCalls(gh), [`body=${rideNote(head)}`])
      assert.equal(labelCalls(gh).length, 0)
    })
  }
})
