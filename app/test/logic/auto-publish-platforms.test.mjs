// #2726：自動發佈沒事做的那一輪自己補官網版本紀錄的平台。還原驗證：runOnce 拿掉 sweepAfterIdle → 接線那支紅。
import test from 'node:test'
import assert from 'node:assert/strict'
import { env, opts, seededState, STATE, T0 } from '../helpers/auto-publish-env.mjs'
import { runOnce, realDeps, ALERT_CAUSES } from '../../../release/auto_publish.mjs'
import { dueVersion, sweepPlatforms, WINDOW_MS, GAP_MS, MAX_WRITES, FAILED_CAUSE } from '../../../release/auto_publish_platforms.mjs'

const published = (ago) => ({ result: 'published', at: new Date(T0 - ago).toISOString(), runId: 1 })
const ok = (o) => ({ status: 0, stdout: JSON.stringify(o), stderr: '' })

// 假的發版事實：官網一定有；Linux、Play 看開關
const factsGh = (v, have) => (args) => {
  if (args[0] === 'release') {
    const names = [`ASN_${v}_x64-setup.exe`, ...(have.linux ? [`ASN_${v}_amd64.AppImage`, `ASN_${v}_amd64.deb`] : [])]
    return ok({ isDraft: false, assets: names.map((name) => ({ name })) })
  }
  if (args[1].includes('/jobs')) return ok({ jobs: [{ name: 'android-upload', conclusion: 'success' }] })
  return ok({ workflow_runs: have.play ? [{ id: 7, head_branch: `android-v${v}`, run_number: 1 }] : [] })
}

function rig({ have = { linux: true, play: true }, current = ['官網'], writeStatus = 0 } = {}) {
  const writes = []
  const alerts = { raised: [], resolved: [] }
  let record = current
  const io = {
    gh: factsGh('0.3.9', have),
    readPlatforms: async () => record,
    asnCli: (args) => {
      writes.push(args)
      if (!writeStatus) record = args.filter((_, i) => args[i - 1] === '--platform')
      return { status: writeStatus, stdout: '', stderr: 'boom' }
    },
    log: () => {},
    alerts: { raise: (...a) => alerts.raised.push(a), resolve: (c) => alerts.resolved.push(c) },
  }
  let marks = {}
  const done = { 'desktop@0.3.9': published(60_000) }
  const round = async (n = 0) => {
    const next = await sweepPlatforms({ done, marks, now: T0 + n * GAP_MS, ...io })
    if (next) marks = next
    return next
  }
  return { writes, alerts, round, marks: () => marks, record: () => record }
}

test('#2726 只看最新發成的那一版，而且要在 24 小時內；舊版不回頭寫', () => {
  const done = { 'desktop@0.3.8': published(3_600_000), 'desktop@0.3.10': published(60_000), 'desktop@0.3.9': published(120_000), 'linux@0.3.11': published(0) }
  assert.equal(dueVersion(done, {}, T0), '0.3.10')
  assert.equal(dueVersion(done, { '0.3.10': { complete: true } }, T0), null, '最新的齊了：不退回去看舊版')
  assert.equal(dueVersion(done, { '0.3.10': { checkedAt: T0 - GAP_MS + 1 } }, T0), null, '剛看過')
  assert.equal(dueVersion(done, {}, T0 + WINDOW_MS), null, '超過時限')
  assert.equal(dueVersion({ 'desktop@0.3.8': { result: 'seeded', at: 'x' } }, {}, T0), null)
})

test('#2726 缺就補、只加不減、齊了只做一次', async () => {
  const r = rig({ current: ['官網', '別的'] })
  await r.round(0)
  assert.deepEqual(r.record(), ['官網', 'Linux', 'Play', '別的'])
  assert.equal(r.marks()['0.3.9'].complete, true)
  assert.equal(await r.round(1), null)
  assert.equal(r.writes.length, 1)
})

test('#2726 Play 還沒上：先補 Linux，沒有新平台不重寫，上了再補', async () => {
  const have = { linux: true, play: false }
  const r = rig({ have })
  await r.round(0)
  await r.round(1)
  assert.equal(r.writes.length, 1)
  have.play = true
  await r.round(2)
  assert.deepEqual(r.record(), ['官網', 'Linux', 'Play'])
  assert.equal(r.writes.length, 2)
})

test('#2726 寫不進去要告警，而且次數有上限', async () => {
  const r = rig({ writeStatus: 2 })
  for (let n = 0; n < MAX_WRITES + 3; n++) await r.round(n)
  assert.equal(r.writes.length, MAX_WRITES)
  assert.equal(r.alerts.raised.length, MAX_WRITES + 3)
  assert.equal(r.alerts.raised[0][0], FAILED_CAUSE)
  assert.deepEqual(r.alerts.resolved, [])
  assert.ok(ALERT_CAUSES.includes(FAILED_CAUSE), '--ack-alert 要認得')
})

test('#2726 沒事做的那一輪真的會叫；查不到 GitHub 不讓這一輪壞掉', async () => {
  const state = seededState({ done: { 'desktop@0.3.9': published(60_000), 'linux@0.3.9': published(30_000) } })
  const e = env({ files: { [STATE]: JSON.stringify(state) } })
  const runList = e.deps.gh
  const writes = []
  const facts = factsGh('0.3.9', { linux: true, play: true })
  e.deps.gh = (args) => (args[0] === 'run' ? runList(args) : facts(args))
  e.deps.asnCli = (args) => { writes.push(args); return { status: 0, stdout: '', stderr: '' } }
  e.deps.readPlatforms = async () => ['官網']
  assert.equal((await runOnce(opts, e.deps)).outcome, 'wait')
  assert.deepEqual(writes, [['site', 'release', '--version', '0.3.9', '--platform', '官網', '--platform', 'Linux', '--platform', 'Play']])
  await runOnce(opts, e.deps)
  assert.equal(writes.length, 1, '記在 notices：下一輪不重寫')

  const broken = env({ files: { [STATE]: JSON.stringify(state) } })
  const list = broken.deps.gh
  broken.deps.gh = (args) => (args[0] === 'run' ? list(args) : { status: 1, stdout: '', stderr: 'HTTP 502' })
  broken.deps.readPlatforms = async () => ['官網']
  assert.equal((await runOnce(opts, broken.deps)).outcome, 'wait')
})

test('#2726 實際執行時有給讀版本紀錄的函式', () => {
  assert.equal(typeof realDeps({ state: STATE }).readPlatforms, 'function')
})
