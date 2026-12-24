import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { behindOthers, copyOfTemplate, listedByGh } from '../helpers/release-line-repo.mjs'
import { cleanupLines, cleanupPlan, KEEP_LINES, linesOnRemote } from '../../../release/line_cleanup.mjs'

const IDENT = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false']
const gitIn = cwd => args => execFileSync('git', [...IDENT, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const spawnGit = cwd => args => {
  const r = spawnSync('git', [...IDENT, ...args], { cwd, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}
const ok = stdout => ({ status: 0, stdout, stderr: '' })

function buildRepo(dir, { lines, tags, extraRefs }) {
  gitIn(dir)(['init', '--quiet', '--bare', '--initial-branch=main', 'origin.git'])
  gitIn(dir)(['clone', '--quiet', 'origin.git', 'work'])
  const work = path.join(dir, 'work')
  const git = gitIn(work)
  fs.writeFileSync(path.join(work, 'a.txt'), 'a')
  git(['add', '.'])
  git(['commit', '--quiet', '-m', 'base'])
  git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'])
  for (const v of lines) git(['push', '--quiet', 'origin', `HEAD:refs/heads/release/${v}`])
  for (const ref of extraRefs) git(['push', '--quiet', 'origin', `HEAD:${ref}`])
  for (const t of tags) { git(['tag', t]); git(['push', '--quiet', 'origin', `refs/tags/${t}`]) }
}

function withRepo({ lines = [], tags = [], extraRefs = [] }, body) {
  const opts = { lines, tags, extraRefs }
  const { dir } = copyOfTemplate(JSON.stringify(opts), 'line-cleanup-4661-', d => buildRepo(d, opts))
  try {
    const work = path.join(dir, 'work')
    const git = gitIn(work)
    const origin = path.join(dir, 'origin.git')
    const remoteLines = () => gitIn(origin)(['for-each-ref', '--format=%(refname)', 'refs/heads/release/', 'refs/heads/release-abandoned/']).split('\n').filter(Boolean).map(r => r.replace('refs/heads/', ''))
    return body({ git: spawnGit(work), work: git, origin: gitIn(origin), remoteLines })
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

const full = v => [`v${v}`, `android-v${v}`, `linux-v${v}`]
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `0.3.${from + i}`)
const ghOpen = (heads, extra = {}) => args => {
  assert.ok(args.includes('open'), '只查開著的 PR')
  return ok(JSON.stringify(listedByGh(args, behindOthers(heads.map(h => ({ headRefName: h, isCrossRepository: false, ...extra }))))))
}

test('#4661 清理：只留最近 5 條，其餘刪掉；留下的還在', () => {
  const lines = range(20, 31)
  withRepo({ lines, tags: lines.flatMap(full) }, t => {
    const r = cleanupLines({ git: t.git, gh: ghOpen([]) })
    assert.equal(r.status, 'cleaned', r.text)
    assert.deepEqual(r.deleted.sort(), range(20, 26).sort())
    assert.deepEqual(t.remoteLines().sort(), range(27, 31).map(v => `release/${v}`).sort())
    assert.equal(KEEP_LINES, 5)
  })
})

test('#4661 清理：標籤沒打齊（還在發版中）、有開著 PR、最新標籤所在的線，都跳過不刪', () => {
  const lines = range(20, 31)
  const tags = lines.filter(v => !['0.3.21', '0.3.22'].includes(v)).flatMap(full)
  withRepo({ lines, tags: [...tags, 'v0.3.21', 'android-v0.3.21'] }, t => {
    const r = cleanupLines({ git: t.git, gh: ghOpen(['release/0.3.22']) })
    assert.equal(r.status, 'cleaned', r.text)
    assert.ok(!r.deleted.includes('0.3.21') && !r.deleted.includes('0.3.22'), r.text)
    assert.deepEqual(t.remoteLines().filter(x => ['release/0.3.21', 'release/0.3.22'].includes(x)).sort(), ['release/0.3.21', 'release/0.3.22'])
    assert.ok(r.skipped.some(s => s.version === '0.3.21' && /沒打齊/.test(s.why)))
    assert.ok(r.skipped.some(s => s.version === '0.3.22' && /開著的 PR/.test(s.why)))
  })
  withRepo({ lines: range(20, 31), tags: ['v0.3.20', 'android-v0.3.20', 'linux-v0.3.20'] }, t => {
    const r = cleanupLines({ git: t.git, gh: ghOpen([]) })
    assert.ok(t.remoteLines().includes('release/0.3.20'), '最新標籤所在的線不刪')
    assert.ok(r.skipped.some(s => s.version === '0.3.20' && /最新標籤/.test(s.why)))
    assert.ok(!r.deleted.includes('0.3.20'))
  })
})

test('#4661 清理：release-abandoned 與不是版號格式的分支一律不碰', () => {
  const lines = range(20, 31)
  withRepo({ lines, tags: lines.flatMap(full), extraRefs: ['refs/heads/release-abandoned/0.3.5', 'refs/heads/release-abandoned/0.3.25', 'refs/heads/release/foo', 'refs/heads/release/0.3.7-rc1', 'refs/heads/release/0.3'] }, t => {
    cleanupLines({ git: t.git, gh: ghOpen([]) })
    const left = t.remoteLines()
    for (const keep of ['release-abandoned/0.3.5', 'release-abandoned/0.3.25', 'release/foo', 'release/0.3.7-rc1', 'release/0.3']) assert.ok(left.includes(keep), `${keep} 被刪了：${left}`)
  })
})

test('#4661 清理：只報告模式一個都不刪', () => {
  const lines = range(20, 31)
  withRepo({ lines, tags: lines.flatMap(full) }, t => {
    const r = cleanupLines({ git: t.git, gh: ghOpen([]), dryRun: true })
    assert.equal(r.status, 'cleaned')
    assert.equal(r.deleted.length, 7)
    assert.equal(t.remoteLines().length, 12)
  })
})

test('#4661 清理：不到 5 條不動；剛好 5 條不動', () => {
  for (const lines of [range(20, 22), range(20, 24)]) {
    withRepo({ lines, tags: lines.flatMap(full) }, t => {
      const r = cleanupLines({ git: t.git, gh: ghOpen([]) })
      assert.equal(r.status, 'idle')
      assert.equal(t.remoteLines().length, lines.length)
    })
  }
})

test('#4661 清理：別人 fork 的 PR 同名分支不算「有開著的 PR」', () => {
  const lines = range(20, 31)
  withRepo({ lines, tags: lines.flatMap(full) }, t => {
    const gh = () => ok(JSON.stringify([{ headRefName: 'release/0.3.20', isCrossRepository: true }]))
    const r = cleanupLines({ git: t.git, gh })
    assert.ok(r.deleted.includes('0.3.20'))
  })
})

test('#4661 清理：查不到（git 或 gh 失敗、輸出讀不懂）就一個都不刪', () => {
  const lines = range(20, 31)
  withRepo({ lines, tags: lines.flatMap(full) }, t => {
    for (const gh of [() => ({ status: 1, stdout: '', stderr: 'boom' }), () => ok('不是 json')]) {
      const r = cleanupLines({ git: t.git, gh })
      assert.equal(r.status, 'error')
      assert.equal(t.remoteLines().length, 12)
    }
    const badGit = args => (args[0] === 'ls-remote' && args.includes('--tags') ? { status: 128, stdout: '', stderr: 'no network' } : t.git(args))
    assert.equal(cleanupLines({ git: badGit, gh: ghOpen([]) }).status, 'error')
    const noList = args => (args[0] === 'ls-remote' && args.includes('--heads') ? { status: 128, stdout: '', stderr: 'no network' } : t.git(args))
    assert.equal(cleanupLines({ git: noList, gh: ghOpen([]) }).status, 'error')
    assert.equal(t.remoteLines().length, 12)
  })
})

test('#4661 清理：列出之後那條線又被推進，刪的時候發現不一樣就不刪', () => {
  const lines = range(20, 31)
  withRepo({ lines, tags: lines.flatMap(full) }, t => {
    let moved = false
    const git = args => {
      if (args[0] === 'push' && !moved) {
        moved = true
        t.work(['commit', '--quiet', '--allow-empty', '-m', 'late'])
        t.work(['push', '--quiet', '--force', 'origin', 'HEAD:refs/heads/release/0.3.20'])
      }
      return t.git(args)
    }
    const r = cleanupLines({ git, gh: ghOpen([]) })
    assert.equal(r.status, 'error', r.text)
    assert.ok(t.remoteLines().includes('release/0.3.20'), '被推進過的線不能刪')
    assert.ok(!t.remoteLines().includes('release/0.3.21'), '其他正常的照刪')
  })
})

test('#4661 清理規則：版號用數字比，不是字串比（0.3.9 比 0.3.10 舊）', () => {
  assert.deepEqual(linesOnRemote(`${'a'.repeat(40)}\trefs/heads/release-abandoned/0.3.5\n${'b'.repeat(40)}\trefs/heads/release/0.3.x\n${'c'.repeat(40)}\trefs/heads/release/0.3.7-rc1`), [], '只認 release/ 加三段數字')
  const lines = linesOnRemote(['0.3.9', '0.3.10', '0.3.100', '0.3.11', '0.3.12', '0.3.13', '0.3.14'].map(v => `${'a'.repeat(40)}\trefs/heads/release/${v}`).join('\n'))
  assert.deepEqual(lines.map(l => l.version), ['0.3.100', '0.3.14', '0.3.13', '0.3.12', '0.3.11', '0.3.10', '0.3.9'])
  const plan = cleanupPlan({ lines, tags: lines.flatMap(l => full(l.version)), openVersions: [] })
  assert.deepEqual(plan.remove.map(l => l.version), ['0.3.10', '0.3.9'])
})
