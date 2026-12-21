import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as publisher from '../../../release/auto_publish.mjs'

const { runOnce, REQUIRED_DEPS, GH_FAIL_NOTICE_MS } = publisher
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const REPO = path.resolve('/repo')
const STATE = '/w/state.json'
const T0 = Date.parse('2026-12-21T15:00:00Z')
const DESKTOP_RUN = '50813907656'
const LINUX_RUN = '50813945977'

const succeeded = (names) => names.map((name) => ({ name, conclusion: 'success' }))
const DESKTOP_JOBS = succeeded(['guard', 'site-draft', 'desktop', 'install-check (update)', 'attest', 'install-check (plain)', 'desktop-sign', 'notify', 'desktop-publish', 'site-publish', 'site-record'])
const LINUX_JOBS = succeeded(['guard', 'linux', 'linux-bridge', 'attest-linux', 'linux-sign', 'notify', 'linux-publish', 'linux-site-publish', 'linux-site-record'])
const skipped = (jobs, names) => jobs.map((j) => (names.includes(j.name) ? { ...j, conclusion: 'skipped' } : j))

const done = (result) => ({ result, at: 'x', runId: null })
const seeded = ({ done: more = {}, ...rest } = {}) => ({ v: 1, done: { 'desktop@0.4.1': done('seeded'), 'linux@0.4.1': done('seeded'), ...more }, pending: {}, inflight: null, seeded: true, since: { desktop: '0.4.1', linux: '0.4.1' }, seedNoticed: false, pausedNoticed: false, ...rest })
const row = (headBranch, id) => ({ databaseId: Number(id), headBranch, headSha: id.padStart(40, '0'), status: 'completed', conclusion: 'success', createdAt: '2026-12-21T13:43:00Z', attempt: 1 })
const RUNS = { 'asn-release.yml': [row('v0.4.2', DESKTOP_RUN)], 'asn-release-linux.yml': [row('linux-v0.4.2', LINUX_RUN)] }
const opts = { state: STATE, room: 'r1', dryRunOnly: true }

function env({ state = seeded(), jobs = {}, viewStatus = 0 } = {}) {
  const files = new Map([[STATE, JSON.stringify(state)], ...REQUIRED_DEPS.map((p) => [path.join(REPO, p), 'x'])])
  const clock = { t: T0 }
  const calls = { views: [], spawn: [], posts: [] }
  const missing = () => Object.assign(new Error('no'), { code: 'ENOENT' })
  const deps = {
    pid: 4242, repoRoot: REPO, now: () => clock.t,
    gh: (args) => {
      if (args[1] === 'view' && args[0] === 'run') {
        calls.views.push(args[2])
        return viewStatus ? { status: viewStatus, stdout: '', stderr: 'HTTP 502' } : { status: 0, stdout: JSON.stringify({ jobs: jobs[args[2]] ?? [] }), stderr: '' }
      }
      return { status: 0, stdout: JSON.stringify(RUNS[args[args.indexOf('--workflow') + 1]] ?? []), stderr: '' }
    },
    git: (args) => ({ status: 0, stdout: args.join(' ').startsWith('rev-parse --verify') ? `${'c'.repeat(40)}\n` : '', stderr: '' }),
    spawn: (...a) => { calls.spawn.push(a); return { status: 1, stdout: '線上已經是 0.4.2：要重發同一版請加 --same-version', stderr: '' } },
    asnCli: (args) => { calls.posts.push(args[args.indexOf('--body') + 1]); return { status: 0, stdout: '', stderr: '' } },
    exists: (p) => files.has(p),
    readFile: (p) => { if (!files.has(p)) throw missing(); return files.get(p) },
    writeFile: (p, s) => files.set(p, s),
    rename: (a, b) => { if (!files.has(a)) throw missing(); files.set(b, files.get(a)); files.delete(a) },
    createLock: (p, s) => { if (files.has(p)) throw Object.assign(new Error('exists'), { code: 'EEXIST' }); files.set(p, s) },
    unlink: (p) => files.delete(p),
    pidAlive: () => false,
    log: () => {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ version: '0.4.2' }) }),
  }
  return { deps, calls, files, clock, state: () => JSON.parse(files.get(STATE)) }
}

test('#5753 只試跑模式：GitHub 這次 run 已發佈，兩個平台都記已發佈，不跑本機步驟、不回報失敗', async () => {
  const e = env({ jobs: { [DESKTOP_RUN]: DESKTOP_JOBS, [LINUX_RUN]: LINUX_JOBS } })
  assert.deepEqual(await runOnce(opts, e.deps), { outcome: 'cloud-published', key: 'desktop@0.4.2' })
  assert.deepEqual(await runOnce(opts, e.deps), { outcome: 'cloud-published', key: 'linux@0.4.2' })
  const s = e.state()
  assert.deepEqual([s.done['desktop@0.4.2'].result, s.done['desktop@0.4.2'].runId], ['published', DESKTOP_RUN])
  assert.deepEqual([s.done['linux@0.4.2'].result, s.done['linux@0.4.2'].runId], ['published', LINUX_RUN])
  assert.deepEqual([s.inflight, s.pending], [null, {}])
  assert.equal(e.calls.spawn.length, 0)
  assert.deepEqual(e.calls.posts, [])
})

test('#5753 只試跑模式：發佈工作沒有全部成功，照舊跑本機試跑，失敗照記、照回報', async () => {
  for (const names of [['desktop-publish', 'site-publish', 'site-record'], ['site-publish'], ['desktop-publish']]) {
    const e = env({ jobs: { [DESKTOP_RUN]: skipped(DESKTOP_JOBS, names) } })
    await runOnce(opts, e.deps)
    assert.equal(e.calls.spawn.length, 1, names.join())
    assert.ok(e.calls.spawn[0][1].includes('--dry-run'))
    assert.equal(e.state().done['desktop@0.4.2'].result, 'dryrun-failed')
    assert.equal(e.calls.posts.length, 1)
  }
})

test('#5753 只試跑模式：先前試跑過留下的待正式項目，GitHub 已發佈就收掉，不再擋住後面的版本', async () => {
  const pending = { 'linux@0.4.2': { platform: 'linux', tag: 'linux-v0.4.2', runId: LINUX_RUN, at: 'x' } }
  const e = env({ state: seeded({ done: { 'desktop@0.4.2': done('published') }, pending }), jobs: { [LINUX_RUN]: LINUX_JOBS } })
  assert.deepEqual(await runOnce(opts, e.deps), { outcome: 'cloud-published', key: 'linux@0.4.2' })
  assert.deepEqual(e.state().pending, {})
  assert.equal(e.state().done['linux@0.4.2'].result, 'published')
  assert.equal(e.calls.spawn.length, 0)
})

test('#5753 查不到 run 的工作清單：state 不動、不跑本機步驟，下一輪再查，連續太久才通知一次', async () => {
  const e = env({ viewStatus: 1 })
  const before = e.files.get(STATE)
  assert.deepEqual(await runOnce(opts, e.deps), { outcome: 'gh-failed' })
  assert.equal(e.files.get(STATE), before)
  assert.equal(e.calls.spawn.length, 0)
  assert.deepEqual(e.calls.posts, [])
  e.clock.t += GH_FAIL_NOTICE_MS + 1
  await runOnce(opts, e.deps)
  await runOnce(opts, e.deps)
  assert.equal(e.calls.posts.filter((p) => p.includes('查不到 GitHub')).length, 1)
})

test('#5753 不是只試跑模式：不查工作清單，行為不變', async () => {
  const e = env({ jobs: { [DESKTOP_RUN]: DESKTOP_JOBS } })
  await runOnce({ ...opts, dryRunOnly: false }, e.deps)
  assert.deepEqual(e.calls.views, [])
  assert.equal(e.calls.spawn.length, 1)
})

test('#5753 判斷用的工作名稱都在發版 workflow 裡、由 ASN_CI_PUBLISH 控制、沒有另取顯示名稱', () => {
  for (const w of publisher.WORKFLOWS) {
    const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', w.file), 'utf8').replace(/\r\n/g, '\n')
    for (const name of publisher.CLOUD_PUBLISH_JOBS[w.platform]) {
      const block = yml.split(`\n  ${name}:\n`)[1]?.split(/\n  [a-z0-9-]+:\n/)[0]
      assert.ok(block, `${w.file} 沒有 ${name}`)
      assert.match(block, /^ {4}if: vars\.ASN_CI_PUBLISH == 'true'$/m, name)
      assert.doesNotMatch(block, /^ {4}name:/m, name)
    }
  }
})
