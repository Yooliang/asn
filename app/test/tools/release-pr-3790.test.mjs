import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  composeNotes, createReleasePr, main, noteOf, noteWarnings, OPENED_MARKER, prBody, SECURITY_NOTE, shipsToUsers,
} from '../../../release/release_pr.mjs'
import { FAILED_MESSAGE, openedMessage, RELEASE_PR_EVERY_MS, runFromMain } from '../../../release/release_pr_launch.mjs'
import { parseArgs, realDeps, runDaemon } from '../../../release/auto_publish.mjs'
import { COMMIT_PATHS } from '../../../release/release-tag.mjs'
import { MAIN_MUST_PASS } from '../../../release/tag_check.mjs'
import { evaluate } from '../../../ci/pr-checklist.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'
import { env, opts } from '../helpers/auto-publish-env.mjs'

const APP = ['app/ui/lib/chat/bare-url.mjs']
const member = (number, title, files = APP) => ({ number, title, files })

test('#3790 只有動到使用者那邊正式檔的 PR 寫進更新說明', () => {
  assert.equal(shipsToUsers(['app/ui/a.mjs']), true)
  assert.equal(shipsToUsers(['plugins/claude-mod/hooks/control.ts']), true)
  assert.equal(shipsToUsers(['site_official/public/link/config.mjs']), true)
  assert.equal(shipsToUsers(['shared/a.mjs']), true)
  assert.equal(shipsToUsers(['app/test/ui/a.test.mjs', 'ci/scope.mjs', 'release/release_pr.mjs', 'docs/a.md', 'app/CHANGELOG.md', '.github/workflows/a.yml']), false)
  const { notes, skipped } = composeNotes([member(1, '新增快捷鍵'), member(2, '發版腳本改一下', ['release/a.mjs'])])
  assert.deepEqual(notes, [{ line: '新增：快捷鍵', numbers: [1] }])
  assert.deepEqual(skipped, [2])
})

test('#3790 標題整理成新增、改善、修正，單號拿掉', () => {
  assert.equal(noteOf('開新夥伴的第一句話只送新出現的那位（＃4214）'), '改善：開新夥伴的第一句話只送新出現的那位')
  assert.equal(noteOf('修同名夥伴的提示（#4214）'), '修正：同名夥伴的提示')
  assert.equal(noteOf('fix(chat): 長訊息變慢 (#12)'), '修正：長訊息變慢')
  assert.equal(noteOf('新增：終端選字就複製'), '新增：終端選字就複製')
  assert.equal(noteOf('有發布線時改配腳本（＃3564 第三張，開關關著行為不變）'), '改善：有發布線時改配腳本')
})

test('#3790 涉及安全性的合併成一條、不帶細節', () => {
  const { notes } = composeNotes([member(7, '安全：金鑰外洩的洞補起來'), member(8, '修安全檢查繞過')])
  assert.deepEqual(notes, [{ line: SECURITY_NOTE, numbers: [7, 8] }])
  const body = prBody({ version: '0.3.30', previous: '0.3.29', lastTag: 'v0.3.29', sha: 'a'.repeat(40), notes, skipped: [], missing: [] })
  assert.doesNotMatch(body, /金鑰|繞過/)
})

test('#3790 超過官網條數上限要在 PR 內文講', () => {
  const many = Array.from({ length: 31 }, (_, i) => ({ line: `改善：第 ${i} 項調整`, numbers: [i + 1] }))
  assert.match(noteWarnings(many).join(), /超過官網上限 30 條/)
  assert.deepEqual(noteWarnings(many.slice(0, 30)), [])
  assert.match(noteWarnings([{ line: '改善：支援 <br> 標籤', numbers: [9] }]).join(), /要改寫（#9）/)
})

test('#3790 PR 內文過得了檢查表本身的規則（不靠 release 分支豁免）', () => {
  const { notes } = composeNotes([member(1, '之後再做的提示先不做了'), member(2, '修 @someone 回報的下一版問題')])
  const body = prBody({ version: '0.3.30', previous: '0.3.29', lastTag: 'v0.3.29', sha: 'b'.repeat(40), notes, skipped: [3], missing: [4] })
  const result = evaluate({ title: 'release: 0.3.30', number: 99, body, headRef: 'not-exempt', files: COMMIT_PATHS, baseTitles: [] })
  assert.deepEqual(result.errors, [])
  assert.match(body, /`修正：@someone 回報的下一版問題` ← #2/)
  assert.match(body, /### 沒進更新說明的單號\n#3/)
  assert.match(body, /要人看過、改過再併/)
  assert.match(body, new RegExp(`範圍是 v0\\.3\\.29 之後到主線 ${'b'.repeat(40)}。`), '截止點寫完整 40 碼，守門才比得準（#4604）')
  assert.doesNotMatch(body, /對應 #/)
})

const IDENT = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false']
const gitIn = cwd => args => execFileSync('git', [...IDENT, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z' } })

const json = version => `{\n  "name": "asn",\n  "version": "${version}"\n}\n`
const versionFiles = version => ({
  'app/package.json': json(version),
  'app/src-tauri/tauri.conf.json': json(version),
  'app/src-tauri/Cargo.toml': `[package]\nname = "asn"\nversion = "${version}"\n`,
  'app/src-tauri/Cargo.lock': `[[package]]\nname = "asn"\nversion = "${version}"\n`,
  'plugins/claude-mod/.claude-plugin/plugin.json': json(version),
})

function withRepo(extra, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-pr-3790-'))
  try {
    gitIn(dir)(['init', '--quiet', '--bare', '--initial-branch=main', 'origin.git'])
    gitIn(dir)(['clone', '--quiet', 'origin.git', 'work'])
    const work = path.join(dir, 'work')
    const git = gitIn(work)
    const write = files => {
      for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true })
        fs.writeFileSync(path.join(work, file), text)
      }
    }
    const commit = (files, message) => {
      write(files)
      git(['add', '.'])
      git(['commit', '--quiet', '-m', message])
    }
    git(['checkout', '--quiet', '-B', 'main'])
    const real = file => fs.readFileSync(path.join(repoRoot, file), 'utf8').replace(/\r\n/g, '\n')
    commit({
      ...versionFiles('0.3.29'),
      'app/CHANGELOG.md': '# 版本記錄\n\n## 0.3.29（2026-12-15）\n- 改善：舊的一條\n',
      'release/bump.mjs': real('release/bump.mjs'),
      'build/lib/root.mjs': real('build/lib/root.mjs'),
      ...extra,
    }, 'base')
    git(['tag', 'v0.3.29'])
    for (let i = 1; i <= 5; i++) {
      git(['checkout', '--quiet', '-b', `pack-${i}`, 'main'])
      git(['checkout', '--quiet', '-b', `member-${i}`])
      commit({ [`app/ui/f${i}.mjs`]: `export const n = ${i}\n` }, `work ${i}`)
      git(['checkout', '--quiet', `pack-${i}`])
      git(['merge', '--quiet', '--no-ff', `member-${i}`, '-m', `Merge pull request #10${i}: 修第 ${i} 個毛病（#900${i}）`])
      git(['checkout', '--quiet', 'main'])
      git(['merge', '--quiet', '--no-ff', `pack-${i}`, '-m', `Merge pull request #20${i} from Yooliang/pack/auto-${i}`, '-m', `合併包 auto-${i}： #10${i}${i === 5 ? ' #199' : ''}`])
    }
    git(['push', '--quiet', 'origin', 'main', 'v0.3.29'])
    git(['checkout', '--quiet', '--detach', 'v0.3.29'])
    write({ 'dirty.txt': '呼叫端還沒提交的東西' })
    return body({ dir, work, git, write, commit })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const RUNS = MAIN_MUST_PASS.map((workflowName, i) => ({ databaseId: i + 1, workflowName, status: 'completed', conclusion: 'success', createdAt: '2026-12-15T00:00:00Z', attempt: 1 }))

function fakeGh({ open = [], createError = null } = {}) {
  const calls = []
  const gh = args => {
    calls.push(args)
    if (args[0] === 'run') return JSON.stringify(RUNS)
    if (args[0] === 'api') return '[]'
    if (args[1] === 'list') return JSON.stringify(open)
    if (createError) throw new Error(createError)
    calls.body = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8')
    return 'https://github.com/Yooliang/asn/pull/4250\n'
  }
  return { gh, calls, created: () => calls.filter(a => a[1] === 'create') }
}

const snapshot = git => [git(['rev-parse', 'HEAD']), git(['status', '--porcelain']), git(['worktree', 'list', '--porcelain'])]
const remoteBranch = git => git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.30']).trim()

function start(git, gh, over = {}) {
  const logs = []
  const code = main(over.argv ?? [], { git, gh, log: m => logs.push(m), warn: m => logs.push(m), now: new Date('2026-12-15T20:00:00Z') })
  return { code, logs: logs.join('\n') }
}

test('#3790 整段流程：推上版本分支、開 PR，呼叫端工作樹沒被動，暫時工作樹清掉', () => {
  withRepo({}, ({ work, git }) => {
    const { gh, calls, created } = fakeGh()
    const before = snapshot(git)
    const { code, logs } = start(git, gh)
    assert.equal(code, 0, logs)
    assert.deepEqual(snapshot(git), before)
    assert.equal(fs.readFileSync(path.join(work, 'app/package.json'), 'utf8'), json('0.3.29'))
    assert.match(logs, new RegExp(`${OPENED_MARKER} 0\\.3\\.30 4250`))
    assert.equal(created().length, 1)
    assert.deepEqual(created()[0].slice(created()[0].indexOf('--head'), created()[0].indexOf('--body-file')), ['--head', 'release/0.3.30', '--title', 'release: 0.3.30'])
    assert.ok(remoteBranch(git))
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    const show = file => git(['show', `FETCH_HEAD:${file}`])
    for (const [file, text] of Object.entries(versionFiles('0.3.30'))) assert.equal(show(file), text, file)
    assert.match(show('app/CHANGELOG.md'), /## 0\.3\.30（2026-12-16）\n- 修正：第 1 個毛病\n[\s\S]*- 修正：第 5 個毛病\n\n## 0\.3\.29/)
    assert.deepEqual(git(['diff', '--name-only', 'origin/main', 'FETCH_HEAD']).trim().split('\n').sort(), [...COMMIT_PATHS].sort())
    assert.match(calls.body, /`修正：第 1 個毛病` ← #101/)
    assert.match(calls.body, /找不到合併紀錄的單號\n#199/)
    assert.equal(git(['tag', '--list']).trim(), 'v0.3.29')
  })
})

test('#3790 --dry-run 只印，不建分支不開 PR', () => {
  withRepo({}, ({ git }) => {
    const { gh, created } = fakeGh()
    const before = snapshot(git)
    const { code, logs } = start(git, gh, { argv: ['--dry-run'] })
    assert.equal(code, 0, logs)
    assert.match(logs, /版號：0\.3\.29 → 0\.3\.30/)
    assert.match(logs, /- 修正：第 3 個毛病/)
    assert.match(logs, /## 必填檢查/)
    assert.equal(created().length, 0)
    assert.equal(remoteBranch(git), '')
    assert.deepEqual(snapshot(git), before)
  })
})

test('#3790 重複擋下：開著的版本 PR、遠端已有分支、版號已大於最新標籤', () => {
  const blocked = (arrange, expected, gh = fakeGh()) => withRepo({}, repo => {
    arrange(repo)
    const had = remoteBranch(repo.git)
    const { code, logs } = start(repo.git, gh.gh)
    assert.equal(code, 0, logs)
    assert.match(logs, expected)
    assert.equal(gh.created().length, 0)
    assert.equal(remoteBranch(repo.git), had)
  })
  blocked(() => {}, /開著的 PR 剛好 100 張/, fakeGh({ open: Array.from({ length: 100 }, (_, i) => ({ number: i + 1, headRefName: `fix/${i}` })) }))
  blocked(() => {}, /已經有開著的版本 PR（#77）/, fakeGh({ open: [{ number: 76, headRefName: 'fix/x' }, { number: 77, headRefName: 'release/0.3.30' }] }))
  blocked(({ git }) => git(['push', '--quiet', 'origin', 'v0.3.29^{commit}:refs/heads/release/0.3.30']), /遠端已經有分支 release\/0\.3\.30/)
  blocked(({ git, commit }) => {
    fs.rmSync(path.join(git(['rev-parse', '--show-toplevel']).trim(), 'dirty.txt'))
    git(['checkout', '--quiet', 'main'])
    commit(versionFiles('0.3.30'), 'bumped')
    git(['push', '--quiet', 'origin', 'main'])
  }, /版本 PR 併了還沒打標籤/)
})

test('#3790 有人掛「停發版」就什麼都不做，只印原因', () => {
  withRepo({}, ({ git }) => {
    const { gh, created } = fakeGh()
    const stopped = args => args[0] === 'api' ? '[{"number":5}]' : gh(args)
    const before = snapshot(git)
    const { code, logs } = start(git, stopped)
    assert.equal(code, 0, logs)
    assert.match(logs, /這次不會發[\s\S]*#5 掛著「停發版」/)
    assert.equal(created().length, 0)
    assert.equal(remoteBranch(git), '')
    assert.deepEqual(snapshot(git), before)
  })
})

test('#3790 開 PR 失敗：回報失敗、剛推的分支刪掉、暫時工作樹清掉', () => {
  withRepo({}, ({ git }) => {
    const before = snapshot(git)
    const { code, logs } = start(git, fakeGh({ createError: 'boom' }).gh)
    assert.equal(code, 1)
    assert.match(logs, /版本 PR 沒開成/)
    assert.equal(remoteBranch(git), '')
    assert.deepEqual(snapshot(git), before)
  })
})

test('#3790 開 PR 回失敗但其實開成了：不刪分支，當成開成', () => {
  withRepo({}, ({ git }) => {
    const base = fakeGh({ createError: 'timeout' }).gh
    let tried = false
    const gh = args => {
      if (args[1] === 'create') tried = true
      if (tried && args[1] === 'list' && args.includes('--head')) return JSON.stringify([{ url: 'https://github.com/Yooliang/asn/pull/4251' }])
      return base(args)
    }
    const { code, logs } = start(git, gh)
    assert.equal(code, 0, logs)
    assert.notEqual(remoteBranch(git), '')
    assert.match(logs, new RegExp(`${OPENED_MARKER} 0\\.3\\.30 4251`))
  })
})

test('#3790 開 PR 失敗又刪不掉分支：回報原本的錯，並說分支要人工刪', () => {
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

test('#3790 開 PR 失敗又查不到有沒有開成：分支不刪', () => {
  withRepo({}, ({ git }) => {
    const base = fakeGh({ createError: 'boom' }).gh
    const gh = args => {
      if (args[1] === 'list' && args.includes('--head')) throw new Error('lookup down')
      return base(args)
    }
    const { code, logs } = start(git, gh)
    assert.equal(code, 1)
    assert.notEqual(remoteBranch(git), '')
    assert.match(logs, /要人工刪掉/)
    assert.match(logs, /boom/)
  })
})

test('#3790 改版號失敗也清掉暫時工作樹', () => {
  withRepo({ 'release/bump.mjs': 'process.exit(1)\n' }, ({ git }) => {
    const before = snapshot(git)
    const { gh, created } = fakeGh()
    assert.throws(() => createReleasePr({ git, gh, log: () => {}, warn: () => {} }))
    assert.equal(created().length, 0)
    assert.deepEqual(snapshot(git), before)
  })
})

const STUB = `
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
const base = process.argv[process.argv.indexOf('--work-dir') + 1]
execFileSync('git', ['worktree', 'add', '--quiet', '--detach', path.join(base, 'edit'), 'HEAD'])
console.log('ran-from=' + path.basename(process.cwd()))
console.log('args=' + process.argv.slice(4).join(' '))
`

test('#3790 常駐程式跑的是主線上的那份腳本（自己停在舊提交也一樣），暫時工作樹清掉', () => {
  withRepo({}, ({ dir, work, git, write, commit }) => {
    fs.rmSync(path.join(work, 'dirty.txt'))
    git(['checkout', '--quiet', 'main'])
    commit({ 'release/release_pr.mjs': STUB }, 'stub')
    git(['push', '--quiet', 'origin', 'main'])
    git(['checkout', '--quiet', '--detach', 'v0.3.29'])
    write({ 'dirty.txt': 'x' })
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

const daemon = async (e, over, rounds, step) => runDaemon({ ...opts, interval: 120, once: false, ...over }, e.deps, { proc: new EventEmitter(), rounds, sleep: async () => { e.clock.t += step } })
const prSpawns = e => e.calls.spawn.filter(([, args]) => args[0].endsWith('release_pr.mjs'))

function daemonEnv(status, stdout) {
  const e = env()
  e.deps.spawn = (bin, args, o) => { e.calls.spawn.push([bin, args, o]); return { status, stdout, stderr: '子程序原文' } }
  return e
}

test('#3790 常駐程式沒開旗標就不跑版本 PR', async () => {
  const e = daemonEnv(0, '')
  await daemon(e, {}, 2, RELEASE_PR_EVERY_MS)
  assert.equal(prSpawns(e).length, 0)
})

test('#3790 開旗標後最多每 15 分鐘跑一次，開成貼群組', async () => {
  const e = daemonEnv(0, `${OPENED_MARKER} 0.3.30 4250\n`)
  await daemon(e, { releasePr: true }, 3, RELEASE_PR_EVERY_MS / 2)
  assert.equal(prSpawns(e).length, 2)
  assert.deepEqual(e.calls.posts, [openedMessage('0.3.30', '4250'), openedMessage('0.3.30', '4250')])
  assert.equal(prSpawns(e)[0][1].includes('--dry-run'), false)
})

test('#3790 沒開成只貼一次固定句，不帶子程序原文，發佈迴圈照跑', async () => {
  const e = daemonEnv(1, '')
  await daemon(e, { releasePr: true, dryRunOnly: true }, 3, RELEASE_PR_EVERY_MS)
  assert.equal(prSpawns(e).length, 3)
  assert.deepEqual(e.calls.posts, [FAILED_MESSAGE])
  assert.equal(prSpawns(e)[0][1].includes('--dry-run'), true)
  assert.equal(e.calls.gh.length, 6)
})

test('#3790 旗標：預設關、巡檢可帶、重啟常駐時帶著、不能配一次性子命令', () => {
  assert.equal(parseArgs([]).releasePr, false)
  assert.equal(parseArgs(['--check-alive', '--release-pr']).error, null)
  assert.ok(parseArgs(['--release-pr', '--ack', 'desktop@0.3.1']).error)
  assert.ok(parseArgs(['--release-pr', '--post-pending']).error)
  const lines = []
  const d = realDeps({ state: path.resolve('/w/state.json') }, repoRoot, { start: { platform: 'linux', spawnChild: (bin, args) => { lines.push(args); return { on() {}, unref() {}, pid: 7 } } } })
  d.startDaemon({ state: '/w/s.json', interval: 120, releasePr: true })
  d.startDaemon({ state: '/w/s.json', interval: 120, releasePr: false })
  assert.deepEqual(lines.map(a => a.includes('--release-pr')), [true, false])
})
