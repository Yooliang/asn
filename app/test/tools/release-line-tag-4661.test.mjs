import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { gitIn, IDENT, versionFiles, withRepo } from '../helpers/release-line-repo.mjs'
import { main } from '../../../release/release_pr.mjs'
import { lineTagOnce, realTagCheck } from '../../../release/release_auto.mjs'
import { lineTitleOf } from '../../../release/release_line.mjs'
import { COMMIT_PATHS } from '../../../release/release-tag.mjs'
import { MAIN_LINE_MUST_PASS } from '../../../release/tag_check.mjs'

function fakeGh({ pending = [], open = [], heads = {}, published = ['v0.3.29'], noLinux = false, apiFail = [] } = {}) {
  const calls = []
  const gh = args => {
    calls.push(args)
    if (args[0] === 'run') {
      const sha = args[args.indexOf('--commit') + 1]
      const done = !pending.includes(sha)
      return JSON.stringify(MAIN_LINE_MUST_PASS.filter(n => !(noLinux && n === 'ASN Linux 建置')).map((workflowName, i) => ({ databaseId: i + 1, workflowName, status: done ? 'completed' : 'in_progress', conclusion: done ? 'success' : null, createdAt: '2026-12-15T00:00:00Z', attempt: 1 })))
    }
    if (args[0] === 'api' && /\/releases\/tags\//.test(args[1])) {
      const tag = args[1].split('/').pop()
      if (apiFail.includes(tag)) throw Object.assign(new Error('gh: Internal Server Error (HTTP 500)'), { stderr: 'HTTP 500' })
      if (published.includes(tag)) return JSON.stringify({ draft: false })
      throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' })
    }
    if (args[0] === 'api') return '[]'
    if (args[1] === 'list') return JSON.stringify(args.includes('--head') ? (heads[args[args.indexOf('--head') + 1]] ?? []) : open)
    if (args[1] === 'close') return ''
    calls.body = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8')
    return 'https://github.com/Yooliang/asn/pull/4300\n'
  }
  return { gh, calls }
}

const spawnGit = cwd => args => {
  const r = spawnSync('git', [...IDENT, ...args], { cwd, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

function openLine(git, gh) {
  const out = []
  const code = main(['--release-line'], { git, gh, log: m => out.push(m), warn: m => out.push(m), now: new Date('2026-12-15T20:00:00Z') })
  assert.equal(code, 0)
  assert.ok(gh.body, out.join('\n'))
  return gh.body
}

function lineGh({ git, body, labels = [], draft = true, author = 'bot', tagsFail = false, noLinux = false, cross = false, tipChecks = null }) {
  const calls = []
  const view = version => {
    git(['fetch', '--quiet', 'origin', `release/${version}`])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    const start = git(['rev-parse', 'FETCH_HEAD^']).trim()
    return { number: 4300, state: 'OPEN', title: lineTitleOf(version), isDraft: draft, isCrossRepository: cross, author: { login: author }, headRefName: `release/${version}`, headRefOid: tip, labels, body: body ?? `起點：${start}`, files: COMMIT_PATHS.map(path => ({ path })), patch: git(['diff', '--no-color', start, tip]) }
  }
  const gh = args => {
    calls.push(args)
    const ok = stdout => ({ status: 0, stdout, stderr: '' })
    if (args[0] === 'api' && args[1] === 'user') return ok('bot\n')
    if (args[0] === 'api') return ok('[]')
    if (args[0] === 'run' && tipChecks && args[args.indexOf('--commit') + 1] === gh.tip) return ok(JSON.stringify(tipChecks.map((c, i) => ({ databaseId: 100 + i, createdAt: '2026-12-16T00:00:00Z', attempt: 1, ...c }))))
    if (args[0] === 'run') return ok(JSON.stringify(MAIN_LINE_MUST_PASS.filter(n => !(noLinux && n === 'ASN Linux 建置')).map((workflowName, i) => ({ databaseId: i + 1, workflowName, status: 'completed', conclusion: 'success', createdAt: '2026-12-15T00:00:00Z', attempt: 1 }))))
    if (args[0] === 'issue') return ok('[]')
    if (args[0] === 'pr' && args[1] === 'list') return ok(JSON.stringify(gh.open ? [{ number: 4300, headRefName: gh.open, isCrossRepository: cross, title: lineTitleOf(gh.open.slice('release/'.length)) }] : []))
    if (args[0] === 'pr' && args[1] === 'view') return ok(JSON.stringify(view(gh.version)))
    if (args[0] === 'pr' && args[1] === 'diff') return ok(view(gh.version).patch)
    if (args[0] === 'pr' && args[1] === 'close') return ok('')
    return { status: 1, stdout: '', stderr: 'unexpected ' + args.join(' ') }
  }
  gh.calls = calls
  return gh
}

const createGh = ({ published = ['v0.3.29'], drafts = [] } = {}) => {
  const gh = args => {
    if (args[0] === 'run') return JSON.stringify(MAIN_LINE_MUST_PASS.map((workflowName, i) => ({ databaseId: i + 1, workflowName, status: 'completed', conclusion: 'success', createdAt: '2026-12-15T00:00:00Z', attempt: 1 })))
    if (args[0] === 'api' && /releases\/tags/.test(args[1])) {
      const tag = args[1].split('/').pop()
      if (drafts.includes(tag)) return JSON.stringify({ draft: true })
      if (published.includes(tag)) return JSON.stringify({ draft: false })
      throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' })
    }
    if (args[0] === 'api') return '[]'
    if (args[1] === 'list') return '[]'
    gh.body = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8')
    return 'https://github.com/Yooliang/asn/pull/4300\n'
  }
  return gh
}

const remoteTagList = git => git(['ls-remote', '--tags', 'origin']).split('\n').filter(l => l && !l.includes('^{}')).map(l => l.split('refs/tags/')[1])

const run = (git, gh, extra = {}) => lineTagOnce({ git: spawnGit(git(['rev-parse', '--show-toplevel']).trim()), gh, log: () => {}, lineEnabled: true, authors: ['bot'], ...extra })

function setup(opts, body) {
  withRepo(opts, ctx => {
    const body0 = openLine(ctx.git, createGh())
    const gh = lineGh({ git: ctx.git, body: body0, ...(opts.lineGh ?? {}) })
    gh.open = 'release/0.3.30'
    gh.version = '0.3.30'
    body({ ...ctx, gh })
  })
}

test('#4661 打標籤：發版線乾淨就把三個標籤打在版本提交上，打齊就關掉 PR（不合併）', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    const r = run(git, gh)
    assert.equal(r.status, 'tagged', r.text)
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)).sort(), ['android-v0.3.30', 'linux-v0.3.30', 'v0.3.30'])
    assert.equal(git(['ls-remote', 'origin', 'refs/tags/v0.3.30']).split('\t')[0], tip)
    assert.ok(gh.calls.some(a => a[1] === 'close' && a[2] === '4300'))
    assert.ok(!gh.calls.some(a => a[1] === 'merge'))
  })
})

test('#4661 打標籤：已經有的標籤指到別的提交，不補打剩下的，三個標籤不准指到不同內容', () => {
  setup({ packs: 8 }, ({ git, gh, merges }) => {
    git(['push', '--quiet', 'origin', `${merges[0]}:refs/tags/android-v0.3.30`])
    const r = run(git, gh)
    assert.equal(r.status, 'waiting', r.text)
    assert.match(r.text, new RegExp(`android-v0\\.3\\.30 在 ${merges[0].slice(0, 8)}.*不是同一個`))
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), ['android-v0.3.30'])
    assert.ok(!gh.calls.some(a => a[1] === 'close'))
  })
})

test('#4661 打標籤：三個標籤都在、其中一個指到別處，不算打齊：PR 不關，回報原因', () => {
  setup({ packs: 8 }, ({ git, gh, merges }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    git(['push', '--quiet', 'origin', `${tip}:refs/tags/v0.3.30`, `${tip}:refs/tags/linux-v0.3.30`, `${merges[0]}:refs/tags/android-v0.3.30`])
    const r = run(git, gh)
    assert.equal(r.status, 'waiting', r.text)
    assert.match(r.text, /不是同一個/)
    assert.ok(!gh.calls.some(a => a[1] === 'close'))
  })
})

test('#4661 打標籤：上一輪只推了一個標籤（指到同一個提交）時，這輪補打剩下兩個，三個指到同一個提交', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    git(['push', '--quiet', 'origin', `${tip}:refs/tags/v0.3.30`])
    const r = run(git, gh)
    assert.equal(r.status, 'tagged', r.text)
    assert.deepEqual(r.tagged.sort(), ['android-v0.3.30', 'linux-v0.3.30'])
    for (const t of ['v0.3.30', 'android-v0.3.30', 'linux-v0.3.30']) assert.equal(git(['ls-remote', 'origin', `refs/tags/${t}`]).split('\t')[0], tip, t)
  })
})

test('#4661 打標籤：Update branch 把主線併進發版線，不准打；沒有任何標籤被推', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    git(['checkout', '--quiet', '-B', 'adv', 'origin/main'])
    fs.writeFileSync(path.join(git(['rev-parse', '--show-toplevel']).trim(), 'app/ui/after.mjs'), 'export const a = 1\n')
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'after'])
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'])
    git(['fetch', '--quiet', 'origin', 'main'])
    git(['checkout', '--quiet', '-B', 'rel', 'origin/release/0.3.30'])
    git(['merge', '--quiet', '--no-ff', 'origin/main', '-m', 'Merge branch main into release/0.3.30'])
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.30'])
    const r = run(git, gh)
    assert.equal(r.status, 'blocked', r.text)
    assert.match(r.text, /合併提交|起點|差異/)
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
    assert.ok(!gh.calls.some(a => a[1] === 'close'))
  })
})

test('#4661 打標籤：有人手動把合併提交推上發版線再打標籤，標籤檢查擋下', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    git(['checkout', '--quiet', '-B', 'adv', 'origin/main'])
    fs.writeFileSync(path.join(git(['rev-parse', '--show-toplevel']).trim(), 'app/ui/after.mjs'), 'export const a = 1\n')
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'after'])
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'])
    git(['fetch', '--quiet', 'origin', 'main'])
    git(['checkout', '--quiet', '-B', 'rel', 'origin/release/0.3.30'])
    git(['merge', '--quiet', '--no-ff', 'origin/main', '-m', 'Update branch'])
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.30'])
    const sha = git(['rev-parse', 'HEAD']).trim()
    const check = realTagCheck({ git: spawnGit(git(['rev-parse', '--show-toplevel']).trim()), gh, lineEnabled: true })
    const verdict = check('v0.3.30', 'v', sha)
    assert.equal(verdict.ok, false)
    assert.match(verdict.problems.join('；'), /合併提交|起點/)
  })
})

test('#4661 打標籤：起點上 Linux 建置沒跑過，標籤檢查擋下', () => {
  setup({ packs: 8, lineGh: { noLinux: true } }, ({ git, gh }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    const check = realTagCheck({ git: spawnGit(git(['rev-parse', '--show-toplevel']).trim()), gh, lineEnabled: true })
    const verdict = check('v0.3.30', 'v', tip)
    assert.equal(verdict.ok, false)
    assert.match(verdict.problems.join('；'), /ASN Linux 建置/)
  })
})

test('#4661 打標籤：總開關沒打開，發版線上的標籤不被接受', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    const check = realTagCheck({ git: spawnGit(git(['rev-parse', '--show-toplevel']).trim()), gh, lineEnabled: false })
    assert.equal(check('v0.3.30', 'v', tip).ok, false)
  })
})

test('#4661 打標籤：PR 不是草稿、掛了停發版、內文起點對不上，各自不打', () => {
  for (const [extra, expect] of [[{ draft: false }, /草稿/], [{ labels: [{ name: '停發版' }] }, /停發版/], [{ body: '起點：' + 'a'.repeat(40) }, /起點/]]) {
    setup({ packs: 8, lineGh: extra }, ({ git, gh }) => {
      const r = run(git, gh)
      assert.equal(r.status, 'blocked', r.text)
      assert.match(r.text, expect)
      assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
    })
  }
})

test('#4661 打標籤：外部 fork 的 PR 不算；沒有發版線就閒著', () => {
  setup({ packs: 8, lineGh: { cross: true } }, ({ git, gh }) => {
    assert.equal(run(git, gh).status, 'idle')
    gh.open = null
    assert.equal(run(git, gh).status, 'idle')
  })
})

test('#4661 打標籤：標籤已經齊了但 PR 還開著（上一輪沒關成），這輪只關 PR', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    assert.equal(run(git, gh).status, 'tagged')
    gh.calls.length = 0
    const again = run(git, gh)
    assert.equal(again.status, 'closed', again.text)
    assert.ok(gh.calls.some(a => a[1] === 'close'))
  })
})

test('#4661 打標籤：版本提交底下墊了合併提交或改別的檔的提交，起點不在主線上，不准打', () => {
  for (const kind of ['merge', 'other']) {
    setup({ packs: 8 }, ({ git, gh }) => {
      const top = git(['rev-parse', '--show-toplevel']).trim()
      git(['checkout', '--quiet', '-B', 'adv', 'origin/main'])
      fs.writeFileSync(path.join(top, 'app/ui/after.mjs'), 'export const a = 1\n')
      git(['add', '.'])
      git(['commit', '--quiet', '-m', 'after'])
      git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'])
      git(['fetch', '--quiet', 'origin', 'main'])
      git(['checkout', '--quiet', '-B', 'rel', 'origin/release/0.3.30'])
      if (kind === 'merge') git(['merge', '--quiet', '--no-ff', 'origin/main', '-m', 'Update branch'])
      else { fs.writeFileSync(path.join(top, 'app/ui/stray.mjs'), 'export const s = 1\n'); git(['add', '.']); git(['commit', '--quiet', '-m', 'stray']) }
      fs.appendFileSync(path.join(top, 'app/CHANGELOG.md'), '\n')
      git(['commit', '--quiet', '-am', 'notes only'])
      git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.30'])
      const r = run(git, gh)
      assert.equal(r.status, 'blocked', r.text)
      assert.match(r.text, /起點/)
      assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
      const verdict = realTagCheck({ git: spawnGit(top), gh, lineEnabled: true })('v0.3.30', 'v', git(['rev-parse', 'HEAD']).trim())
      assert.equal(verdict.ok, false)
      assert.match(verdict.problems.join('；'), /起點/)
    })
  }
})

test('#4661 打標籤：連發兩版——第二版的更新說明底稿是第一版的，主線沒更新，也要能打', () => {
  withRepo({ packs: 8 }, ({ git, merges }) => {
    const top = git(['rev-parse', '--show-toplevel']).trim()
    const body1 = openLine(git, createGh())
    const gh1 = lineGh({ git, body: body1 })
    gh1.open = 'release/0.3.30'
    gh1.version = '0.3.30'
    assert.equal(run(git, gh1).status, 'tagged')
    git(['checkout', '--quiet', '-B', 'main', 'origin/main'])
    for (let i = 20; i < 26; i++) {
      git(['checkout', '--quiet', '-b', `pack-${i}`, 'main'])
      git(['checkout', '--quiet', '-b', `member-${i}`])
      fs.writeFileSync(path.join(top, `app/ui/g${i}.mjs`), `export const n = ${i}\n`)
      git(['add', '.'])
      git(['commit', '--quiet', '-m', `work ${i}`])
      git(['checkout', '--quiet', `pack-${i}`])
      git(['merge', '--quiet', '--no-ff', `member-${i}`, '-m', `Merge pull request #11${i}: 修第 ${i} 個新毛病（#910${i}）`])
      git(['checkout', '--quiet', 'main'])
      git(['merge', '--quiet', '--no-ff', `pack-${i}`, '-m', `Merge pull request #30${i} from Yooliang/pack/auto-${i}`, '-m', `合併包 auto-${i}： #11${i}`])
    }
    git(['push', '--quiet', 'origin', 'main'])
    const body2 = openLine(git, createGh({ published: ['v0.3.29', 'v0.3.30'] }))
    const gh2 = lineGh({ git, body: body2 })
    gh2.open = 'release/0.3.31'
    gh2.version = '0.3.31'
    const r = run(git, gh2)
    assert.equal(r.status, 'tagged', r.text)
    git(['fetch', '--quiet', 'origin', 'release/0.3.31'])
    const changelog = git(['show', 'FETCH_HEAD:app/CHANGELOG.md'])
    assert.match(changelog, /## 0\.3\.31（[\s\S]*## 0\.3\.30（[\s\S]*## 0\.3\.29（/)
    assert.ok(remoteTagList(git).includes('v0.3.31'))
  })
})

test('#4661 打標籤：更新說明被動過手腳（底稿的舊段落被改、或多加一段），不打', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    const top = git(['rev-parse', '--show-toplevel']).trim()
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    git(['checkout', '--quiet', '-B', 'rel', 'FETCH_HEAD'])
    const file = path.join(top, 'app/CHANGELOG.md')
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('改善：舊的一條', '改善：被改過的一條'))
    git(['commit', '--quiet', '-am', 'tamper'])
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.30'])
    const r = run(git, gh)
    assert.equal(r.status, 'blocked', r.text)
    assert.match(r.text, /一字不差|剛好一段/)
  })
})

test('#4661 打標籤與開線：最近的 Release 是草稿就略過，取下一個已上架的', () => {
  withRepo({ tags: ['v0.3.30', 'android-v0.3.30', 'linux-v0.3.30'] }, ({ git }) => {
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release-abandoned/0.3.30'])
    const logs = []
    const code = main(['--release-line', '--dry-run'], { git, gh: createGh({ published: ['v0.3.29'], drafts: ['v0.3.30'] }), log: m => logs.push(m), warn: m => logs.push(m), now: new Date('2026-12-15T20:00:00Z') })
    assert.equal(code, 0)
    assert.match(logs.join('\n'), /從最近上架的 v0\.3\.29 起算/)
  })
})

test('#4661 打標籤：版本提交自己的檢查紅了或還在跑，不打標籤、一個都不推；綠了下一輪才打', () => {
  const green = [{ workflowName: 'ASN Node 測試', status: 'completed', conclusion: 'success' }, { workflowName: 'ASN 後端測試', status: 'completed', conclusion: 'success' }, { workflowName: 'ASN Linux 建置', status: 'completed', conclusion: 'success' }]
  const withNode = result => green.map(c => (c.workflowName === 'ASN Node 測試' ? { ...c, ...result } : c))
  setup({ packs: 8, lineGh: { tipChecks: withNode({ conclusion: 'failure' }) } }, ({ git, gh }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    gh.tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    const red = run(git, gh)
    assert.notEqual(red.status, 'tagged', red.text)
    assert.match(red.text, /發版線提交的檢查「ASN Node 測試」失敗了/)
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
  })
  setup({ packs: 8, lineGh: { tipChecks: withNode({ status: 'in_progress', conclusion: null }) } }, ({ git, gh }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    gh.tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    const waiting = run(git, gh)
    assert.notEqual(waiting.status, 'tagged', waiting.text)
    assert.match(waiting.text, /ASN Node 測試」還在跑/)
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
  })
})
