import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { RELEASE_LINE_ENABLED, acceptedRefsOfTag, lineRefOfTag, tagOnAcceptedRef } from '../../../release/release_line.mjs'

const repoRoot = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, repoRoot), 'utf8')

test('#3564 標籤版號對到發布線：三種前綴都取同一個版號，格式不對一律沒有線', () => {
  assert.equal(lineRefOfTag('v0.3.22'), 'origin/release/0.3.22')
  assert.equal(lineRefOfTag('linux-v0.3.22'), 'origin/release/0.3.22')
  assert.equal(lineRefOfTag('android-v0.3.22'), 'origin/release/0.3.22')
  for (const bad of ['', null, undefined, 'v0.3', 'v0.3.22.1', 'v0.3.22-rc1', 'x-v0.3.22', 'release/0.3.22', 'release/0.3.22', 'v0.3.22/../main', 'V0.3.22']) assert.equal(lineRefOfTag(bad), null, String(bad))
  assert.deepEqual(acceptedRefsOfTag('v0.3.22', true), ['origin/main', 'origin/release/0.3.22'])
  assert.deepEqual(acceptedRefsOfTag('nope', true), ['origin/main'])
})

test('#3564 標籤提交的接受判斷：主線或同版號發布線，丟錯與非 true 一律當不接受', () => {
  const seen = []
  assert.equal(tagOnAcceptedRef('v0.3.22', r => (seen.push(r), r === 'origin/main'), true), true)
  assert.deepEqual(seen, ['origin/main'])
  assert.equal(tagOnAcceptedRef('v0.3.22', r => r === 'origin/release/0.3.22', true), true)
  assert.equal(tagOnAcceptedRef('v0.3.22', () => false, true), false)
  assert.equal(tagOnAcceptedRef('v0.3.22', () => 'yes', true), false)
  assert.equal(tagOnAcceptedRef('v0.3.22', () => { throw new Error('x') }, true), false)
  assert.equal(tagOnAcceptedRef('bad', r => r === 'origin/release/0.3.22', true), false)
})

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
  assert.equal(r.status, 0, `git ${args.join(' ')}：${r.stderr}`)
  return r.stdout.trim()
}

test('#3564 真的 git：發布線上的提交接受、別的版號的線與野分支不接受', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'line-'))
  try {
    git(dir, 'init', '-q', '-b', 'main')
    const commit = name => { fs.writeFileSync(path.join(dir, name), name); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', name) }
    commit('a')
    git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    git(dir, 'checkout', '-q', '-b', 'line')
    commit('hotfix')
    const onLine = git(dir, 'rev-parse', 'HEAD')
    git(dir, 'update-ref', 'refs/remotes/origin/release/0.3.22', 'HEAD')
    git(dir, 'checkout', '-q', '-b', 'stray', 'main')
    commit('stray')
    const stray = git(dir, 'rev-parse', 'HEAD')
    git(dir, 'checkout', '-q', 'main')
    const mainTip = git(dir, 'rev-parse', 'HEAD')
    const anc = sha => ref => spawnSync('git', ['merge-base', '--is-ancestor', sha, ref], { cwd: dir }).status === 0
    assert.equal(tagOnAcceptedRef('v0.3.22', anc(mainTip), true), true)
    assert.equal(tagOnAcceptedRef('v0.3.22', anc(onLine), true), true)
    assert.equal(tagOnAcceptedRef('linux-v0.3.22', anc(onLine), true), true)
    assert.equal(tagOnAcceptedRef('v0.3.23', anc(onLine), true), false)
    assert.equal(tagOnAcceptedRef('v0.3.22', anc(stray), true), false)
    assert.equal(tagOnAcceptedRef('v0.3.22', anc(onLine)), RELEASE_LINE_ENABLED)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('#3564 四處標籤檢查都走同一個函式，不再各寫只認 origin/main 的祖先判斷', () => {
  const sources = ['release/tag_check.mjs', 'release/local_sign_publish.mjs', 'release/linux_publish.mjs', 'release/auto_publish.mjs'].map(f => [f, read(f)])
  for (const [f, src] of sources) {
    assert.match(src, /(tagOnAcceptedRef|checkTagRefs)\(/, `${f}：沒有走 release_line 的共用函式`)
    assert.doesNotMatch(src, /'merge-base', '--is-ancestor', [^\]]*'origin\/main'/, `${f}：還有只認 origin/main 的祖先判斷`)
  }
})

test('#3564 #4661 發布線的認得已打開：標籤可以在主線或同版號的發布線上，別版的線不收', () => {
  assert.equal(RELEASE_LINE_ENABLED, true)
  assert.deepEqual(acceptedRefsOfTag('v0.3.22'), ['origin/main', 'origin/release/0.3.22'])
  assert.equal(tagOnAcceptedRef('v0.3.22', r => r === 'origin/release/0.3.22'), true)
  assert.equal(tagOnAcceptedRef('v0.3.22', r => r === 'origin/release/0.3.23'), false)
  assert.deepEqual(acceptedRefsOfTag('v0.3.22', false), ['origin/main'])
})

test('#3564 #4661 標籤兩邊都不在時的訊息跟著接受名單走：主線與同版號的發布線都講', async () => {
  const { checkTag } = await import('../../../release/tag_check.mjs')
  const r = checkTag({ tag: 'v0.3.22', files: {}, git: { isAncestorOfMain: () => false }, prefix: 'v' })
  assert.ok(r.problems.includes('標籤的 commit 不在 origin/main 或 origin/release/0.3.22 上（標籤只能打在 main 或同版號的發布線）'), r.problems.join('；'))
})

test('#3564 這次以哪條線為準：開著且發布線含標籤提交才用它，其餘一律主線', async () => {
  const { baseRefOfTag } = await import('../../../release/release_line.mjs')
  const yes = () => true
  assert.equal(baseRefOfTag('linux-v0.3.22', yes, true), 'origin/release/0.3.22')
  assert.equal(baseRefOfTag('v0.3.22', yes, false), 'origin/main')
  assert.equal(baseRefOfTag('v0.3.22', yes), 'origin/release/0.3.22')
  assert.equal(baseRefOfTag('v0.3.22', () => false, true), 'origin/main')
  assert.equal(baseRefOfTag('v0.3.22', () => { throw new Error('boom') }, true), 'origin/main')
  assert.equal(baseRefOfTag('nightly', yes, true), 'origin/main')
})

test('#3564 兩條線都試：各條的結果分開記，發布線查不到（128）不會算到 origin/main 頭上', async () => {
  const { checkTagRefs, describeTried, notOnRefsMessage, gitAncestorProbe } = await import('../../../release/release_line.mjs')
  const res = checkTagRefs('v0.3.22', ref => (ref === 'origin/main' ? { ok: false, detail: '結束碼 1，' } : { ok: false, detail: '結束碼 128，fatal: Not a valid object name origin/release/0.3.22' }), true)
  assert.equal(res.ok, false)
  assert.deepEqual(res.tried.map(t => t.ref), ['origin/main', 'origin/release/0.3.22'])
  assert.equal(res.tried[0].detail, '結束碼 1，')
  assert.match(res.tried[1].detail, /128.*Not a valid object name/)
  assert.match(describeTried(res.tried), /origin\/main：結束碼 1，；origin\/release\/0\.3\.22：結束碼 128/)
  assert.match(notOnRefsMessage('v0.3.22', res.tried), /不在接受的線上/)
  const thrown = checkTagRefs('v0.3.22', ref => { if (ref === 'origin/main') return false; throw new Error('boom') }, true)
  assert.match(thrown.tried[1].detail, /出錯：boom/)
  assert.equal(thrown.tried[0].detail, '不是祖先')
  const ok = checkTagRefs('v0.3.22', ref => ref === 'origin/release/0.3.22', true)
  assert.equal(ok.ok, true)
  const single = checkTagRefs('v0.3.22', () => false, false)
  assert.equal(notOnRefsMessage('v0.3.22', single.tried), '標籤 v0.3.22 的 commit 不是 origin/main 的祖先（標籤只能打在 main）')
  const bad = gitAncestorProbe(() => { const e = new Error('x'); e.status = 128; throw e }, 'abc')('origin/release/0.3.22')
  assert.equal(bad.ok, false)
  assert.match(bad.detail, /128/)
  assert.equal(gitAncestorProbe(() => { const e = new Error('x'); e.status = 1; throw e }, 'abc')('origin/main').detail, '不是祖先')
})
