import { test } from 'node:test'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { versionFiles, withRepo } from '../helpers/release-line-repo.mjs'
import { lineProblems, OPEN_PR_LIMIT } from '../../../release/line_check.mjs'
import { cleanupLines } from '../../../release/line_cleanup.mjs'
import { autoReleaseOnce, lineTagOnce } from '../../../release/release_auto.mjs'

const ok = stdout => ({ status: 0, stdout, stderr: '' })
const sha = 'a'.repeat(40)
const prs = n => JSON.stringify(Array.from({ length: n }, (_, i) => ({ number: i + 1, headRefName: `work/x-${i}`, isCrossRepository: false })))

function lineCommit(git, files) {
  git(['checkout', '--quiet', '-b', 'line', 'main'])
  for (const [rel, text] of Object.entries(files)) {
    fs.writeFileSync(`${git.work}/${rel}`, text)
  }
  git(['add', '-A'])
  git(['commit', '--quiet', '-m', 'release: 0.3.30'])
  return git(['rev-parse', 'HEAD']).trim()
}

const bump = version => ({
  ...versionFiles(version),
  'app/CHANGELOG.md': `# 版本記錄\n\n## ${version}（2026-12-16）\n- 改善：新的一條\n\n## 0.3.29（2026-12-15）\n- 改善：舊的一條\n`,
})

function inRepo(body) {
  return withRepo({}, ({ git, work }) => {
    const g = Object.assign(args => git(args), { fs, work })
    return body(g)
  })
}

test('#4661 發版線往回找起點：版本提交的內容和版本 PR 用同一套規則檢查', () => {
  inRepo(g => {
    const tip = lineCommit(g, bump('0.3.30'))
    assert.deepEqual(lineProblems(g, tip, { mainRef: 'main', version: '0.3.30' }).problems, [])
  })
  inRepo(g => {
    const files = bump('0.3.30')
    files['app/package.json'] = '{\n  "name": "asn",\n  "version": "0.3.30",\n  "scripts": { "x": "y" }\n}\n'
    const tip = lineCommit(g, files)
    const found = lineProblems(g, tip, { mainRef: 'main', version: '0.3.30' })
    assert.ok(found.problems.some(p => p.includes('同一套檢查') && p.includes('app/package.json')), found.problems.join('\n'))
  })
  inRepo(g => {
    const tip = lineCommit(g, bump('0.3.31'))
    const found = lineProblems(g, tip, { mainRef: 'main', version: '0.3.30' })
    assert.ok(found.problems.some(p => p.includes('同一套檢查') && p.includes('0.3.30')), found.problems.join('\n'))
  })
})

test('#4661 清理：開著的 PR 剛好滿上限當沒讀完，一條線都不清', () => {
  const calls = []
  const git = args => (calls.push(args), ok(''))
  const logs = []
  const full = cleanupLines({ git, gh: () => ok(prs(OPEN_PR_LIMIT)), log: m => logs.push(m) })
  assert.equal(full.status, 'error')
  assert.deepEqual(full.deleted, [])
  assert.ok(full.text.includes(String(OPEN_PR_LIMIT)) && logs.length === 1, full.text)
  assert.ok(!calls.some(a => a.includes('--delete')))
  const under = cleanupLines({ git, gh: () => ok(prs(OPEN_PR_LIMIT - 1)), log: () => {} })
  assert.equal(under.status, 'idle')
})

test('#4661 發版線打標籤與版本 PR 自動合併：開著的 PR 剛好滿上限一樣當沒讀完', () => {
  const git = args => ok(args[0] === 'show' ? '{"version":"0.3.30"}' : args[0] === 'ls-remote' ? ['v', 'android-v', 'linux-v'].map(p => `${sha}\trefs/tags/${p}0.3.30`).join('\n') : '')
  const gh = n => args => (args[0] === 'pr' && args[1] === 'list' ? ok(prs(n)) : ok(''))
  const tag = lineTagOnce({ git, gh: gh(OPEN_PR_LIMIT), log: () => {}, authors: ['bot'], lineEnabled: true })
  assert.equal(tag.status, 'blocked')
  assert.equal(lineTagOnce({ git, gh: gh(OPEN_PR_LIMIT - 1), log: () => {}, authors: ['bot'], lineEnabled: true }).status, 'idle')
  const merge = autoReleaseOnce({ git, gh: gh(OPEN_PR_LIMIT), log: () => {}, authors: ['bot'] })
  assert.equal(merge.status, 'blocked')
  assert.equal(autoReleaseOnce({ git, gh: gh(OPEN_PR_LIMIT - 1), log: () => {}, authors: ['bot'] }).status, 'idle')
})
