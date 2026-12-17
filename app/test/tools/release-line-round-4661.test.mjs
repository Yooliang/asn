import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { IDENT, withRepo } from '../helpers/release-line-repo.mjs'
import { releaseOnce } from '../../../release/release_round.mjs'
import { autoReleaseOnce, isLinePr, lineTagOnce } from '../../../release/release_auto.mjs'
import { lineTitleOf } from '../../../release/release_line.mjs'
import { openedMessage, runFromMain } from '../../../release/release_pr_launch.mjs'

const ok = stdout => ({ status: 0, stdout, stderr: '' })
const spawnGit = cwd => args => {
  const r = spawnSync('git', [...IDENT, ...args], { cwd, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}
const versionPr = { number: 1, headRefName: 'release/0.3.30', title: 'release: 0.3.30', isCrossRepository: false }
const linePr = { number: 2, headRefName: 'release/0.3.30', title: lineTitleOf('0.3.30'), isCrossRepository: false }
const listing = prs => {
  const gh = args => {
    gh.calls.push(args)
    if (args[1] === 'list') return ok(JSON.stringify(args.includes('--head') ? [] : prs))
    return { status: 1, stdout: '', stderr: 'stop' }
  }
  gh.calls = []
  return gh
}
const still = args => ok(args[0] === 'show' ? '{"version":"0.3.29"}' : args[0] === 'ls-remote' ? ['v', 'android-v', 'linux-v'].map(p => `${'a'.repeat(40)}\trefs/tags/${p}0.3.29`).join('\n') : '')
const viewed = gh => gh.calls.filter(a => a[1] === 'view').map(a => a[2])

test('#4661 同名分支靠標題分辨：版本 PR 那條路不碰發版線，發版線那條路不碰版本 PR', () => {
  assert.equal(isLinePr(linePr), true)
  assert.equal(isLinePr(versionPr), false)
  for (const [prs, auto, line] of [[[linePr], [], ['2']], [[versionPr], ['1'], []]]) {
    const a = listing(prs)
    autoReleaseOnce({ git: still, gh: a, log: () => {}, authors: ['bot'], tagCheck: () => ({ ok: true }) })
    assert.deepEqual(viewed(a), auto)
    const b = listing(prs)
    lineTagOnce({ git: still, gh: b, log: () => {}, authors: ['bot'], lineEnabled: true })
    assert.deepEqual(viewed(b), line)
  }
})

test('#4661 常駐那一輪：總開關開著才看發版線；合回主線與版本 PR 兩種狀態都會跑', () => {
  for (const lineEnabled of [true, false]) {
    const gh = listing([versionPr, linePr])
    const r = releaseOnce({ git: still, gh, log: () => {}, authors: ['bot'], lineEnabled, tagCheck: () => ({ ok: true }) })
    assert.deepEqual(viewed(gh).sort(), lineEnabled ? ['1', '2'] : ['1'])
    assert.equal(r.status, 'error', r.text)
  }
  const idle = releaseOnce({ git: still, gh: listing([]), log: () => {}, authors: ['bot'], lineEnabled: true })
  assert.equal(idle.status, 'idle', idle.text)
})

test('#4661 常駐開線：主線上的總開關打開就走發版線，沒打開走版本 PR', () => {
  for (const enabled of [true, false]) {
    withRepo({ enabled }, ({ work, git }) => {
      let argv = null
      const real = spawnGit(work)
      const deps = {
        git: args => real(args),
        log: () => {},
        spawn: (_, args) => { argv = args; return { status: 0, stdout: '', stderr: '' } },
      }
      git(['checkout', '--quiet', 'main'])
      const r = runFromMain(deps)
      assert.equal(argv.includes('--release-line'), enabled)
      assert.equal(r.line, enabled)
      assert.ok(!fs.existsSync(path.dirname(argv[0])))
    })
  }
  assert.match(openedMessage('0.3.30', '7', true), /發版線已開.*不用合併/)
  assert.match(openedMessage('0.3.30', '7'), /版本 PR 已開.*看過改過再併/)
})
