import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pushSiteToMain, SITE_FILES } from '../../../release/site_to_main.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const L = SITE_FILES[0], I = SITE_FILES[1]
const latest = v => `${JSON.stringify({ version: v, platforms: { 'windows-x86_64': { url: `u${v}` } } }, null, 2)}\n`

const mkWorld = (mainVersion = '0.3.21') => {
  const root = tmpDir('stm-')
  const run = (cwd, ...a) => {
    const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}：${r.stderr}`)
    return r.stdout
  }
  const origin = path.join(root, 'origin.git'), work = path.join(root, 'work'), other = path.join(root, 'other')
  run(root, 'init', '-q', '--bare', '-b', 'main', origin)
  run(root, 'clone', '-q', origin, work)
  const put = (dir, rel, t) => { const f = path.join(dir, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t) }
  put(work, L, latest(mainVersion)); put(work, I, '<a href="old">下載</a>\n'); put(work, 'docs/a.md', 'v1\n')
  run(work, 'add', '-A'); run(work, 'commit', '-q', '-m', 'init'); run(work, 'push', '-q', 'origin', 'main')
  run(root, 'clone', '-q', origin, other)
  const git = args => run(work, ...args)
  const ctx = { root, work, other, put, run, git, tmpN: 0 }
  ctx.mkTmp = () => path.join(root, `wt${ctx.tmpN++}`)
  return ctx
}
const callPush = (c, over = {}) => pushSiteToMain({
  git: c.git, fsx: fs, repoRoot: c.work, mkTmp: c.mkTmp, log: () => {}, version: '0.3.22', message: '發版 v0.3.22',
  runTests: () => ({ ok: true }), isPublic: () => true,
  build: main => ({ [L]: latest('0.3.22'), [I]: main[I].replace('old', 'new') }),
  ...over,
})

test('#3564 官網檔推主線：套在最新主線上，只動兩個官網檔，別人剛併進主線的檔不被洗掉', async () => {
  const c = mkWorld()
  c.put(c.other, 'docs/a.md', 'v2-別人剛併的\n'); c.put(c.other, I, '<a href="old">下載</a>\n<p>別人加的說明</p>\n')
  c.run(c.other, 'add', '-A'); c.run(c.other, 'commit', '-q', '-m', 'docs'); c.run(c.other, 'push', '-q', 'origin', 'main')
  const r = await callPush(c)
  assert.equal(r.pushed, true)
  c.run(c.work, 'fetch', '-q', 'origin')
  const show = f => c.run(c.work, 'show', `origin/main:${f}`)
  assert.equal(show('docs/a.md'), 'v2-別人剛併的\n')
  assert.match(show(I), /別人加的說明/)
  assert.match(show(I), /href="new"/)
  assert.equal(JSON.parse(show(L)).version, '0.3.22')
  assert.equal(c.run(c.work, 'diff', '--name-only', 'origin/main~1', 'origin/main').split('\n').filter(Boolean).sort().join(), `${I},${L}`.split(',').sort().join())
})

test('#3564 官網檔推主線：版號只准往前，主線官網比這次新就不套也不推', async () => {
  const c = mkWorld('0.3.30')
  await assert.rejects(callPush(c), /只准往前/)
  c.run(c.work, 'fetch', '-q', 'origin')
  assert.equal(JSON.parse(c.run(c.work, 'show', `origin/main:${L}`)).version, '0.3.30')
})

test('#3564 官網檔推主線：Release 不是真的公開（回 false、丟錯）就不套', async () => {
  for (const isPublic of [() => false, () => { throw new Error('x') }, () => 'yes']) {
    const c = mkWorld()
    await assert.rejects(callPush(c, { isPublic }), /不是公開/)
  }
})

test('#3564 官網檔推主線：內容已經一樣就不提交；推送被拒會從新的主線重做', async () => {
  const c = mkWorld()
  const first = await callPush(c)
  assert.equal(first.pushed, true)
  const again = await callPush(c)
  assert.equal(again.pushed, false)
  const c2 = mkWorld()
  let n = 0
  const git = args => {
    if (args[0] === 'push' && n++ === 0) {
      c2.put(c2.other, 'docs/a.md', 'v3\n'); c2.run(c2.other, 'add', '-A'); c2.run(c2.other, 'commit', '-q', '-m', 'race'); c2.run(c2.other, 'push', '-q', 'origin', 'main')
    }
    return c2.git(args)
  }
  const r = await callPush(c2, { git })
  assert.equal(r.pushed, true)
  c2.run(c2.work, 'fetch', '-q', 'origin')
  assert.equal(c2.run(c2.work, 'show', 'origin/main:docs/a.md'), 'v3\n')
})

test('#3564 官網檔推主線：測試沒過、推送用盡都不動工作樹，兩個官網檔與原本一模一樣', async () => {
  for (const over of [{ runTests: () => ({ ok: false }) }, { git: args => { if (args[0] === 'push') throw new Error('rejected'); return c.git(args) } }]) {
    var c = mkWorld()
    const before = c.run(c.work, 'status', '--porcelain')
    await assert.rejects(callPush(c, over))
    assert.equal(c.run(c.work, 'status', '--porcelain'), before)
    assert.equal(fs.readFileSync(path.join(c.work, ...L.split('/')), 'utf8'), latest('0.3.21'))
    assert.equal(fs.readFileSync(path.join(c.work, ...I.split('/')), 'utf8'), '<a href="old">下載</a>\n')
  }
})

test('#3564 部署後主線的 site_official/ 又動了→觸發一次 site-deploy；沒動不觸發；觸發失敗要報錯不當成功', async () => {
  const { redeployIfSiteMoved } = await import('../../../release/site_to_main.mjs')
  const c = mkWorld()
  const pushed = await callPush(c)
  const calls = []
  const gh = a => { calls.push(a) }
  assert.equal(redeployIfSiteMoved({ git: c.git, gh, repo: 'o/r', sha: pushed.sha, log: () => {} }), false)
  assert.equal(calls.length, 0)
  c.run(c.other, 'pull', '-q', 'origin', 'main')
  c.put(c.other, 'site_official/public/new.html', 'x'); c.run(c.other, 'add', '-A'); c.run(c.other, 'commit', '-q', '-m', 'site'); c.run(c.other, 'push', '-q', 'origin', 'main')
  assert.equal(redeployIfSiteMoved({ git: c.git, gh, repo: 'o/r', sha: pushed.sha, log: () => {} }), true)
  assert.deepEqual(calls[0], ['workflow', 'run', 'site-deploy.yml', '--repo', 'o/r', '--ref', 'main'])
  assert.throws(() => redeployIfSiteMoved({ git: c.git, gh: () => { throw new Error('nope') }, repo: 'o/r', sha: pushed.sha, log: () => {} }), /觸發 site-deploy\.yml 失敗/)
})

test('#3564 兩支發版腳本部署後都要呼叫 redeployIfSiteMoved，checkout 不帶 --force', () => {
  for (const f of ['release/local_sign_publish.mjs', 'release/linux_publish.mjs']) for (const fn of ['redeployIfSiteMoved', 'reuseReleaseSig']) assert.match(fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8'), new RegExp(`${fn}\\(`), `${f} ${fn}`)
  assert.doesNotMatch(fs.readFileSync(new URL('../../../release/site_to_main.mjs', import.meta.url), 'utf8'), /--force', '--detach/)
})

test('#3584 Linux 重跑：主線已有同簽章同網址的 Linux 項→原樣保留；簽章或網址不同、沒開 allowSame 都照舊停', async () => {
  const { mergeLinuxLatest } = await import('../../../release/linux_latest_lib.mjs')
  const win = { 'windows-x86_64': { signature: 'W', url: 'wu' } }
  const text = v => `${JSON.stringify({ version: '0.3.22', platforms: { ...win, 'linux-x86_64': v } }, null, 2)}\n`
  const have = text({ signature: 'S', url: 'u' })
  const same = mergeLinuxLatest({ latestText: have, version: '0.3.22', signature: ' S\n', url: 'u', allowSame: true })
  assert.equal(same.text, have)
  assert.throws(() => mergeLinuxLatest({ latestText: have, version: '0.3.22', signature: 'S', url: 'u' }), /已經有/)
  assert.throws(() => mergeLinuxLatest({ latestText: have, version: '0.3.22', signature: 'OTHER', url: 'u', allowSame: true }), /已經有/)
  assert.throws(() => mergeLinuxLatest({ latestText: have, version: '0.3.22', signature: 'S', url: 'other', allowSame: true }), /已經有/)
  assert.doesNotThrow(() => mergeLinuxLatest({ latestText: have, version: '0.3.22', signature: 'x', url: 'x', precheck: true }))
})

test('#5159 官網檔推主線：mkTmp 回既有空資料夾，推完資料夾不留', async () => {
  const c = mkWorld()
  const wt = path.join(c.root, 'wt-existing')
  fs.mkdirSync(wt)
  const r = await callPush(c, { mkTmp: () => wt })
  assert.equal(r.pushed, true)
  assert.equal(fs.existsSync(wt), false)
})
