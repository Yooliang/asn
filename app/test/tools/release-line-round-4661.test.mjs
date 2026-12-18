import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { IDENT, withRepo } from '../helpers/release-line-repo.mjs'
import { releaseOnce } from '../../../release/release_round.mjs'
import { isLinePr, lineTagOnce } from '../../../release/release_auto.mjs'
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

test('#4661 同名分支靠標題分辨：發版線那條路不碰舊標題的版本 PR', () => {
  assert.equal(isLinePr(linePr), true)
  assert.equal(isLinePr(versionPr), false)
  for (const [prs, line] of [[[linePr], ['2']], [[versionPr], []]]) {
    const b = listing(prs)
    lineTagOnce({ git: still, gh: b, log: () => {}, authors: ['bot'] })
    assert.deepEqual(viewed(b), line)
  }
})

test('#4661 #5097 常駐那一輪只剩發版線：舊標題的版本 PR 不讀、不合併；沒有總開關，舊的 lineEnabled 傳了也照看發版線', () => {
  for (const extra of [{}, { lineEnabled: false }]) {
    const gh = listing([versionPr, linePr])
    const r = releaseOnce({ git: still, gh, log: () => {}, authors: ['bot'], tagCheck: () => ({ ok: true }), ...extra })
    assert.deepEqual(viewed(gh), ['2'])
    assert.ok(!gh.calls.some(a => a[1] === 'merge'), JSON.stringify(gh.calls))
    assert.equal(r.status, 'error', r.text)
  }
  const idle = releaseOnce({ git: still, gh: listing([]), log: () => {}, authors: ['bot'] })
  assert.equal(idle.status, 'idle', idle.text)
})

test('#4661 常駐開線：不帶 --release-line，主線上留著舊總開關檔也一律跑主線上開發版線那支', () => {
  for (const baseFiles of [{}, { 'release/release_line.mjs': 'export const RELEASE_LINE_ENABLED = false\n' }]) {
    withRepo({ baseFiles }, ({ work, git }) => {
      let argv = null
      const real = spawnGit(work)
      const deps = {
        git: args => real(args),
        log: () => {},
        spawn: (_, args) => { argv = args; return { status: 0, stdout: '', stderr: '' } },
      }
      git(['checkout', '--quiet', 'main'])
      const r = runFromMain(deps)
      assert.equal(argv.includes('--release-line'), false)
      assert.ok(argv[0].endsWith('release_pr.mjs'))
      assert.equal(r.status, 0)
      assert.ok(!fs.existsSync(path.dirname(argv[0])))
    })
  }
  assert.match(openedMessage('0.3.30', '7'), /發版線已開：版本 0\.3\.30（#7）.*不用合併/)
  assert.doesNotMatch(openedMessage('0.3.30', '7'), /版本 PR 已開/)
})
