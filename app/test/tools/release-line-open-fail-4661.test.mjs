import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { withRepo } from '../helpers/release-line-repo.mjs'
import { main, OPENED_MARKER } from '../../../release/release_pr.mjs'
import { runFromMain } from '../../../release/release_pr_launch.mjs'
import { MAIN_LINE_MUST_PASS } from '../../../release/tag_check.mjs'

function fakeGh({ createError = null, headLookup = () => [] } = {}) {
  const calls = []
  const gh = args => {
    calls.push(args)
    if (args[0] === 'run') return JSON.stringify(MAIN_LINE_MUST_PASS.map((workflowName, i) => ({ databaseId: i + 1, workflowName, status: 'completed', conclusion: 'success', createdAt: '2026-12-15T00:00:00Z', attempt: 1 })))
    if (args[0] === 'api' && /\/releases\/tags\//.test(args[1])) {
      if (args[1].endsWith('/v0.3.29')) return JSON.stringify({ draft: false })
      throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' })
    }
    if (args[0] === 'api') return '[]'
    if (args[1] === 'list') return JSON.stringify(args.includes('--head') ? headLookup() : [])
    if (createError) throw new Error(createError)
    return 'https://github.com/Yooliang/asn/pull/4300\n'
  }
  return { gh, calls, created: () => calls.filter(a => a[1] === 'create') }
}

const start = (git, gh, argv = []) => {
  const logs = []
  const code = main(argv, { git, gh, log: m => logs.push(m), warn: m => logs.push(m), now: new Date('2026-12-15T20:00:00Z'), floor: '0.0.0' })
  return { code, logs: logs.join('\n') }
}
const snapshot = git => [git(['rev-parse', 'HEAD']), git(['status', '--porcelain']), git(['worktree', 'list', '--porcelain'])]
const remoteBranch = git => git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.30']).trim()
const dirty = (work, body) => {
  fs.writeFileSync(path.join(work, 'dirty.txt'), '呼叫端還沒提交的東西')
  return body()
}

test('#4661 沒帶 --release-line 就開發版線；還沒重啟的常駐程式帶著它也照收', () => {
  withRepo({}, ({ git }) => {
    const { gh, created } = fakeGh()
    const { code, logs } = start(git, gh)
    assert.equal(code, 0, logs)
    assert.match(logs, new RegExp(`${OPENED_MARKER} 0\\.3\\.30 4300`))
    assert.ok(created()[0].includes('--draft'))
    assert.match(created()[0][created()[0].indexOf('--title') + 1], /發版線，不合併/)
    git(['push', '--quiet', 'origin', ':refs/heads/release/0.3.30'])
    const old = start(git, fakeGh().gh, ['--release-line', '--dry-run'])
    assert.equal(old.code, 0, old.logs)
    assert.match(old.logs, /起點：[0-9a-f]{40}/)
  })
})

test('#4661 開 PR 失敗：回報發版線沒開成、剛推的分支刪掉、暫時工作樹清掉', () => {
  withRepo({}, ({ git, work }) => dirty(work, () => {
    const before = snapshot(git)
    const { code, logs } = start(git, fakeGh({ createError: 'boom' }).gh)
    assert.equal(code, 1)
    assert.match(logs, /發版線沒開成/)
    assert.equal(remoteBranch(git), '')
    assert.deepEqual(snapshot(git), before)
  }))
})

test('#4661 開 PR 回失敗但其實開成了：不刪分支，當成開成', () => {
  withRepo({}, ({ git }) => {
    const { gh } = fakeGh({ createError: 'timeout', headLookup: () => [{ url: 'https://github.com/Yooliang/asn/pull/4301' }] })
    const { code, logs } = start(git, gh)
    assert.equal(code, 0, logs)
    assert.notEqual(remoteBranch(git), '')
    assert.match(logs, new RegExp(`${OPENED_MARKER} 0\\.3\\.30 4301`))
  })
})

test('#4661 開 PR 失敗又刪不掉分支：回報原本的錯，並說分支要人工刪', () => {
  withRepo({}, ({ git }) => {
    const stuck = args => {
      if (args.some(a => String(a).startsWith(':refs/heads/'))) throw new Error('delete refused')
      return git(args)
    }
    const { code, logs } = start(stuck, fakeGh({ createError: 'boom' }).gh)
    assert.equal(code, 1)
    assert.match(logs, /要人工刪掉/)
    assert.match(logs, /boom/)
    assert.doesNotMatch(logs, /delete refused/)
  })
})

test('#4661 開 PR 失敗又查不到有沒有開成：分支不刪', () => {
  withRepo({}, ({ git }) => {
    const { gh } = fakeGh({ createError: 'boom', headLookup: () => { throw new Error('lookup down') } })
    const { code, logs } = start(git, gh)
    assert.equal(code, 1)
    assert.notEqual(remoteBranch(git), '')
    assert.match(logs, /要人工刪掉/)
    assert.match(logs, /boom/)
  })
})

test('#4661 版號提交做不成也清掉暫時工作樹，不推分支不開 PR', () => {
  withRepo({}, ({ git, work }) => dirty(work, () => {
    const before = snapshot(git)
    const broken = args => {
      if (args[0] === '-C' && args[2] === 'commit') throw new Error('commit refused')
      return git(args)
    }
    const { gh, created } = fakeGh()
    const { code, logs } = start(broken, gh)
    assert.equal(code, 1)
    assert.match(logs, /發版線沒開成[\s\S]*commit refused/)
    assert.equal(created().length, 0)
    assert.equal(remoteBranch(git), '')
    assert.deepEqual(snapshot(git), before)
  }))
})

test('#4661 有人掛「停發版」就不開線，只印原因', () => {
  withRepo({}, ({ git, work }) => dirty(work, () => {
    const { gh, created } = fakeGh()
    const stopped = args => (args[0] === 'api' && !/\/releases\/tags\//.test(args[1]) ? '[{"number":5}]' : gh(args))
    const before = snapshot(git)
    const { code, logs } = start(git, stopped)
    assert.equal(code, 0, logs)
    assert.match(logs, /不開發版線[\s\S]*#5 掛著「停發版」/)
    assert.equal(created().length, 0)
    assert.equal(remoteBranch(git), '')
    assert.deepEqual(snapshot(git), before)
  }))
})

const STUB = `
import { execFileSync } from 'node:child_process'
import path from 'node:path'
const base = process.argv[process.argv.indexOf('--work-dir') + 1]
execFileSync('git', ['worktree', 'add', '--quiet', '--detach', path.join(base, 'edit'), 'HEAD'])
console.log('ran-from=' + path.basename(process.cwd()))
console.log('args=' + process.argv.slice(4).join(' '))
`

test('#3790 常駐程式跑的是主線上的那份腳本（自己停在舊提交也一樣），暫時工作樹清掉', () => {
  withRepo({}, ({ dir, work, git }) => {
    git(['checkout', '--quiet', 'main'])
    fs.mkdirSync(path.join(work, 'release'), { recursive: true })
    fs.writeFileSync(path.join(work, 'release/release_pr.mjs'), STUB)
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'stub'])
    git(['push', '--quiet', 'origin', 'main'])
    git(['checkout', '--quiet', '--detach', 'v0.3.29'])
    dirty(work, () => {
      const run = bin => (args, o = {}) => spawnSync(bin, args, { cwd: work, encoding: 'utf8', ...o })
      const tmpRoot = path.join(dir, 'tmp')
      fs.mkdirSync(tmpRoot)
      const before = snapshot(git)
      const logs = []
      const r = runFromMain({ git: run('git'), spawn: (bin, args, o) => run(bin)(args, o), log: m => logs.push(m) }, { dryRun: true, tmpRoot })
      assert.equal(r.status, 0, r.stderr)
      assert.match(r.stdout, /ran-from=script\nargs=--dry-run/)
      assert.deepEqual(logs, [])
      assert.deepEqual(fs.readdirSync(tmpRoot), [])
      assert.deepEqual(snapshot(git), before)
    })
  })
})
