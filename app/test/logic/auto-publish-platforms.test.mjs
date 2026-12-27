import test from 'node:test'
import assert from 'node:assert/strict'
import { env, opts, seededState, STATE, T0 } from '../helpers/auto-publish-env.mjs'
import { runOnce, realDeps, ALERT_CAUSES } from '../../../release/auto_publish.mjs'
import { dueVersion, sweepPlatforms, sweepRound, WINDOW_MS, GAP_MS, GRACE_MS, MAX_WRITES, FAILED_CAUSE } from '../../../release/auto_publish_platforms.mjs'
import { realReadPlatforms, READ_PLATFORMS_TIMEOUT_MS } from '../../../release/site_record_platforms.mjs'

const published = (ago) => ({ result: 'published', at: new Date(T0 - ago).toISOString(), runId: 1 })
const ok = (o) => ({ status: 0, stdout: JSON.stringify(o), stderr: '' })

const factsGh = (v, have) => (args) => {
  if (args[0] === 'release') {
    const names = [`ASN_${v}_x64-setup.exe`, ...(have.linux ? [`ASN_${v}_amd64.AppImage`, `ASN_${v}_amd64.deb`] : [])]
    return ok({ isDraft: false, assets: names.map((name) => ({ name })) })
  }
  if (args[1].includes('/jobs')) return ok({ jobs: have.jobs ?? [{ name: 'android-upload', conclusion: 'success' }] })
  return ok({ workflow_runs: have.play ? [{ id: 7, head_branch: `android-v${v}`, run_number: 1, status: have.runStatus ?? 'completed' }] : [] })
}

function fakeAlerts() {
  const rec = { raised: [], resolved: [], refs: new Set(), active: false }
  rec.raise = (...a) => { rec.raised.push(a); rec.refs.add(a[3]); rec.active = true }
  rec.resolveIfDrained = (cause, covered, queueEmpty) => {
    if (!rec.active) return { remain: 0, resolved: false }
    for (const c of covered) rec.refs.delete(c)
    const resolved = rec.refs.size === 0 && queueEmpty() === true
    if (resolved) { rec.active = false; rec.resolved.push(cause) }
    return { remain: rec.refs.size, resolved }
  }
  return rec
}

function rig({ have = { linux: true, play: true }, current = ['官網'], writeStatus = 0 } = {}) {
  const writes = []
  const alerts = fakeAlerts()
  const site = { writeStatus, record: current }
  const io = {
    gh: factsGh('0.3.9', have),
    readPlatforms: async () => site.record,
    asnCli: (args) => {
      writes.push(args)
      if (!site.writeStatus) site.record = args.filter((_, i) => args[i - 1] === '--platform')
      return { status: site.writeStatus, stdout: '', stderr: 'boom' }
    },
    log: () => {},
    alerts,
  }
  let marks = {}
  const done = { 'desktop@0.3.9': published(60_000) }
  const round = async (n = 0) => {
    const next = await sweepPlatforms({ done, marks, now: T0 + n * GAP_MS, ...io })
    if (next) marks = next
    return next
  }
  return { writes, alerts, round, site, marks: () => marks, record: () => site.record }
}

function rigMany(versions, { failWrite = [] } = {}) {
  const writes = []
  const alerts = fakeAlerts()
  const records = Object.fromEntries(Object.keys(versions).map((v) => [v, ['官網']]))
  const io = {
    gh: (args) => {
      const text = args.join(' ')
      const v = Object.keys(versions).find((x) => text.includes(`v${x}&`) || text.includes(`v${x} `)) ?? Object.keys(versions)[0]
      return factsGh(v, versions[v])(args)
    },
    readPlatforms: async (v) => records[v] ?? null,
    asnCli: (args) => {
      writes.push(args)
      if (failWrite.includes(args[3])) return { status: 2, stdout: '', stderr: 'boom' }
      records[args[3]] = args.filter((_, i) => args[i - 1] === '--platform')
      return { status: 0, stdout: '', stderr: '' }
    },
    log: () => {},
    alerts,
  }
  const done = Object.fromEntries(Object.keys(versions).map((v, i) => [`desktop@${v}`, published(60_000 * (i + 1))]))
  let marks = {}
  const round = async (n = 0) => {
    const next = await sweepPlatforms({ done, marks, now: T0 + n * 120_000, ...io })
    if (next) marks = next
    return next
  }
  return { writes, alerts, round, records, marks: () => marks }
}

test('#6788 24 小時內發成的各版都看、新的先看；齊了與剛看過的跳過；超過時限不回頭寫', () => {
  const done = { 'desktop@0.3.8': published(3_600_000), 'desktop@0.3.10': published(60_000), 'desktop@0.3.9': published(120_000), 'linux@0.3.11': published(0) }
  assert.equal(dueVersion(done, {}, T0), '0.3.10')
  assert.equal(dueVersion(done, { '0.3.10': { complete: true } }, T0), '0.3.9', '最新的齊了：接著看前一版')
  assert.equal(dueVersion(done, { '0.3.10': { complete: true }, '0.3.9': { complete: true } }, T0), '0.3.8')
  assert.equal(dueVersion(done, { '0.3.10': { complete: true }, '0.3.9': { complete: true }, '0.3.8': { complete: true } }, T0), null)
  assert.equal(dueVersion(done, { '0.3.10': { checkedAt: T0 - GAP_MS + 1 } }, T0), '0.3.9', '剛看過的那版先放著')
  assert.equal(dueVersion(done, {}, T0 + WINDOW_MS), null, '超過時限')
  assert.equal(dueVersion({ 'desktop@0.3.8': { result: 'seeded', at: 'x' } }, {}, T0), null)
  assert.equal(dueVersion({ 'desktop@0.3.8': { result: 'dryrun-failed', at: new Date(T0).toISOString() } }, {}, T0), null, '沒真的發成的不寫')
})

test('#6788 兩版接得近：新的補完再補前一版，兩版的記號都留著、不輪流重查', async () => {
  const r = rigMany({ '0.3.10': { linux: true, play: true }, '0.3.9': { linux: true, play: true } })
  await r.round(0)
  assert.deepEqual(r.records['0.3.10'], ['官網', 'Linux', 'Play'])
  assert.deepEqual(r.records['0.3.9'], ['官網'])
  await r.round(1)
  assert.deepEqual(r.records['0.3.9'], ['官網', 'Linux', 'Play'])
  assert.deepEqual(Object.keys(r.marks()).sort(), ['0.3.10', '0.3.9'])
  assert.equal(await r.round(2), null)
  assert.equal(r.writes.length, 2)
})

test('#6788 一版沒補成的告警，不會被另一版補成功而清掉', async () => {
  const r = rigMany({ '0.3.10': { linux: true, play: true }, '0.3.9': { linux: true, play: true } }, { failWrite: ['0.3.10'] })
  await r.round(0)
  await r.round(1)
  assert.equal(r.marks()['0.3.10'].failed, true)
  assert.equal(r.marks()['0.3.9'].complete, true)
  assert.equal(r.alerts.raised.length, 1)
  assert.equal(r.alerts.raised[0][3], 'desktop@0.3.10')
  assert.deepEqual(r.alerts.resolved, [], '0.3.10 還沒補成，不能因為 0.3.9 好了就清告警')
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

test('#2726 版本紀錄還沒寫：不寫入、之後寫了才補', async () => {
  const r = rig({ current: null })
  await r.round(0)
  assert.equal(r.writes.length, 0)
  assert.ok(!r.marks()['0.3.9'].complete)
  r.site.record = ['官網']
  await r.round(1)
  assert.equal(r.writes.length, 1)
})

test('#6788 發成超過 30 分鐘、官網還是沒有這一版的紀錄：要告警，沒到之前先等', async () => {
  const r = rig({ current: null })
  await r.round(0)
  await r.round(1)
  assert.deepEqual(r.alerts.raised, [], '剛發成，紀錄晚一點寫是正常的')
  await r.round(2)
  assert.equal(r.alerts.raised.length, 1)
  assert.deepEqual(r.alerts.raised[0].slice(0, 2), [FAILED_CAUSE, FAILED_CAUSE])
  assert.equal(r.alerts.raised[0][3], 'desktop@0.3.9')
  assert.ok(2 * GAP_MS + 60_000 > GRACE_MS)
  const resolvedBefore = r.alerts.resolved.length
  r.site.record = ['官網']
  await r.round(3)
  assert.equal(r.alerts.resolved.length, resolvedBefore + 1)
  assert.equal(r.alerts.resolved.at(-1), FAILED_CAUSE)
  assert.equal(r.record().includes('Play'), true)
})

test('#2726 失敗之後補成了：告警清掉', async () => {
  const r = rig({ writeStatus: 2 })
  await r.round(0)
  assert.deepEqual(r.alerts.resolved, [])
  r.site.writeStatus = 0
  await r.round(1)
  assert.deepEqual(r.alerts.resolved, [FAILED_CAUSE])
  assert.equal(r.marks()['0.3.9'].complete, true)
  assert.ok(!r.marks()['0.3.9'].failed)
})

test('#2726 查詢或存檔出錯都不往外丟', async () => {
  const logs = []
  const raised = []
  const base = {
    done: { 'desktop@0.3.9': published(60_000) }, marks: {},
    alerts: { raise: (...a) => raised.push(a), resolveIfDrained: () => ({ remain: 0, resolved: false }) },
  }
  const deps = { now: () => T0, gh: factsGh('0.3.9', { linux: true, play: true }), asnCli: () => ({ status: 0 }), log: (m) => logs.push(m) }
  await sweepRound({ ...base, deps: { ...deps, readPlatforms: async () => { throw new Error('讀不到') } }, save: () => {} })
  assert.equal(raised.length, 1)
  await sweepRound({ ...base, deps: { ...deps, readPlatforms: async () => ['官網'] }, save: () => { throw new Error('磁碟滿了') } })
  assert.ok(logs.some((m) => m.includes('磁碟滿了')), logs.join('\n'))
})

test('#6788 帶 --dry-run-only（電腦版由雲端發佈）照樣補，只認 done 裡記為已發佈的版本', async () => {
  const state = seededState({ done: { 'desktop@0.3.9': published(60_000), 'linux@0.3.9': published(30_000) } })
  const e = env({ files: { [STATE]: JSON.stringify(state) } })
  const runList = e.deps.gh
  const facts = factsGh('0.3.9', { linux: true, play: true })
  e.deps.gh = (args) => (args[0] === 'run' ? runList(args) : facts(args))
  const writes = []
  e.deps.asnCli = (args) => { writes.push(args); return { status: 0, stdout: '', stderr: '' } }
  e.deps.readPlatforms = async () => ['官網', 'Linux']
  assert.equal((await runOnce({ ...opts, dryRunOnly: true }, e.deps)).outcome, 'wait')
  assert.deepEqual(writes, [['site', 'release', '--version', '0.3.9', '--platform', '官網', '--platform', 'Linux', '--platform', 'Play']])

  const notPublished = seededState({ done: { 'desktop@0.3.9': { result: 'dryrun-failed', at: new Date(T0 - 60_000).toISOString(), runId: 1 } } })
  const f = env({ files: { [STATE]: JSON.stringify(notPublished) } })
  const writes2 = []
  const reads = []
  f.deps.asnCli = (args) => { writes2.push(args); return { status: 0, stdout: '', stderr: '' } }
  f.deps.readPlatforms = async (v) => { reads.push(v); return ['官網'] }
  await runOnce({ ...opts, dryRunOnly: true }, f.deps)
  assert.deepEqual([writes2, reads], [[], []])
})

test('#6795 --dry-run-only 下雲端發佈卡住（這一輪決定的是待正式發佈）：補平台照跑，不被略過', async () => {
  const state = seededState({
    done: { 'desktop@0.3.9': published(60_000) },
    pending: { 'desktop@0.3.10': { platform: 'desktop', tag: 'v0.3.10', runId: 110, at: new Date(T0 - 30_000).toISOString() } },
  })
  const e = env({ files: { [STATE]: JSON.stringify(state) } })
  const runList = e.deps.gh
  const facts = factsGh('0.3.9', { linux: true, play: true })
  e.deps.gh = (args) => (args[0] === 'run' && args[1] === 'view' ? ok({ jobs: [] }) : args[0] === 'run' ? runList(args) : facts(args))
  const writes = []
  const reads = []
  e.deps.asnCli = (args) => { writes.push(args); return { status: 0, stdout: '', stderr: '' } }
  e.deps.readPlatforms = async (v) => { reads.push(v); return ['官網'] }
  assert.equal((await runOnce({ ...opts, dryRunOnly: true }, e.deps)).outcome, 'dry-run-only')
  assert.deepEqual(reads, ['0.3.9'])
  assert.deepEqual(writes, [['site', 'release', '--version', '0.3.9', '--platform', '官網', '--platform', 'Linux', '--platform', 'Play']])
})

test('#6795 手機發版的 android-upload 沒成功：Linux 照寫、Play 不寫，要告警；補跑成功後補上 Play、拿掉這一版', async () => {
  const have = { linux: true, play: true, jobs: [{ name: 'android-upload', conclusion: 'failure' }] }
  const r = rig({ have })
  await r.round(0)
  assert.deepEqual(r.record(), ['官網', 'Linux'])
  assert.equal(r.alerts.raised.length, 1)
  assert.deepEqual(r.alerts.raised[0].slice(0, 2), [FAILED_CAUSE, FAILED_CAUSE])
  assert.equal(r.alerts.raised[0][3], 'desktop@0.3.9')
  assert.equal(r.marks()['0.3.9'].failed, true)
  assert.ok(!r.marks()['0.3.9'].complete)
  have.jobs = [{ name: 'android-upload', conclusion: 'success' }]
  await r.round(1)
  assert.deepEqual(r.record(), ['官網', 'Linux', 'Play'])
  assert.deepEqual(r.alerts.resolved, [FAILED_CAUSE])
  assert.equal(r.alerts.refs.size, 0)
  assert.equal(r.marks()['0.3.9'].complete, true)
  assert.ok(!r.marks()['0.3.9'].failed)
})

test('#6795 手機發版找不到 android-upload（被略過、取消）也算沒補成；還在跑與沒打手機標籤的不算漏', async () => {
  const gone = rig({ have: { linux: true, play: true, jobs: [] } })
  await gone.round(0)
  assert.equal(gone.record().includes('Play'), false)
  assert.equal(gone.alerts.raised.length, 1)
  const running = rig({ have: { linux: true, play: true, runStatus: 'in_progress', jobs: [{ name: 'android-upload', conclusion: null }] } })
  await running.round(0)
  assert.deepEqual(running.alerts.raised, [])
  const untagged = rig({ have: { linux: true, play: false } })
  await untagged.round(0)
  assert.deepEqual(untagged.alerts.raised, [])
  assert.equal(untagged.record().includes('Play'), false)
})

test('#6795 告警過的版本掉出 24 小時後，下一版補好不會把告警清掉', async () => {
  const alerts = fakeAlerts()
  const records = { '0.3.9': ['官網'], '0.3.10': ['官網'] }
  const io = {
    gh: (args) => factsGh(args.join(' ').includes('0.3.10') ? '0.3.10' : '0.3.9', { linux: true, play: true })(args),
    readPlatforms: async (v) => records[v],
    asnCli: (args) => {
      if (args[3] === '0.3.9') return { status: 2, stdout: '', stderr: 'boom' }
      records[args[3]] = args.filter((_, i) => args[i - 1] === '--platform')
      return { status: 0, stdout: '', stderr: '' }
    },
    log: () => {},
    alerts,
  }
  const done = { 'desktop@0.3.9': published(60_000) }
  let marks = await sweepPlatforms({ done, marks: {}, now: T0, ...io })
  assert.equal(marks['0.3.9'].failed, true)
  assert.deepEqual([...alerts.refs], ['desktop@0.3.9'])
  done['desktop@0.3.10'] = published(-WINDOW_MS)
  marks = await sweepPlatforms({ done, marks, now: T0 + WINDOW_MS + 60_000, ...io })
  assert.equal(marks['0.3.10'].complete, true)
  assert.equal(marks['0.3.9'], undefined, '0.3.9 已掉出 24 小時，不再查')
  assert.deepEqual(alerts.resolved, [], '0.3.9 沒補成：不能因為 0.3.10 好了就清告警')
  assert.deepEqual([...alerts.refs], ['desktop@0.3.9'])
})

test('#6812 手機發版失敗之後補跑還在進行：保留告警；補跑又失敗照樣告警；補跑成功才補 Play 並清掉', async () => {
  const failure = [{ name: 'android-upload', conclusion: 'failure' }]
  const pending = [{ name: 'android-upload', conclusion: null }]
  const have = { linux: true, play: true, jobs: failure }
  const r = rig({ have })
  await r.round(0)
  assert.equal(r.alerts.raised.length, 1)
  Object.assign(have, { runStatus: 'in_progress', jobs: pending })
  await r.round(1)
  assert.equal(r.marks()['0.3.9'].failed, true, '補跑還在進行：不能先當成沒壞')
  assert.deepEqual(r.alerts.resolved, [])
  assert.deepEqual([...r.alerts.refs], ['desktop@0.3.9'])
  Object.assign(have, { runStatus: 'completed', jobs: failure })
  await r.round(2)
  assert.equal(r.marks()['0.3.9'].failed, true)
  assert.deepEqual(r.alerts.resolved, [])
  Object.assign(have, { runStatus: 'in_progress', jobs: pending })
  await r.round(3)
  assert.equal(r.marks()['0.3.9'].failed, true)
  assert.equal(r.record().includes('Play'), false)
  Object.assign(have, { runStatus: 'completed', jobs: [{ name: 'android-upload', conclusion: 'success' }] })
  await r.round(4)
  assert.deepEqual(r.record(), ['官網', 'Linux', 'Play'])
  assert.deepEqual(r.alerts.resolved, [FAILED_CAUSE])
  assert.equal(r.alerts.refs.size, 0)
  assert.equal(r.marks()['0.3.9'].failed, undefined)
  assert.equal(r.marks()['0.3.9'].androidFailed, undefined)
  assert.equal(r.marks()['0.3.9'].complete, true)
})

test('#6812 手機發版失敗：「官網平台已是最新」與「寬限期內還沒有版本紀錄」這兩條路也帶失敗記號、不清告警', async () => {
  const have = { linux: true, play: true, jobs: [{ name: 'android-upload', conclusion: 'failure' }] }
  const latest = rig({ have, current: ['官網', 'Linux'] })
  await latest.round(0)
  assert.equal(latest.writes.length, 0, '官網平台已是最新，不寫')
  assert.equal(latest.marks()['0.3.9'].failed, true)
  assert.equal(latest.alerts.raised.length, 1)
  await latest.round(1)
  assert.equal(latest.marks()['0.3.9'].failed, true)
  assert.deepEqual(latest.alerts.resolved, [])
  const grace = rig({ have, current: null })
  await grace.round(0)
  assert.equal(grace.writes.length, 0)
  assert.equal(grace.marks()['0.3.9'].failed, true)
  assert.equal(grace.alerts.raised.length, 1)
  assert.equal(grace.alerts.raised[0][3], 'desktop@0.3.9')
})

test('#6812 手機發版失敗之後人工已補上 Play：不再告警，不用等 --ack-alert', async () => {
  const have = { linux: true, play: true, jobs: [{ name: 'android-upload', conclusion: 'failure' }] }
  const r = rig({ have })
  await r.round(0)
  assert.equal(r.alerts.raised.length, 1)
  r.site.record = ['官網', 'Linux', 'Play']
  await r.round(1)
  assert.deepEqual(r.alerts.resolved, [FAILED_CAUSE])
  assert.equal(r.marks()['0.3.9'].complete, true)
  assert.equal(r.marks()['0.3.9'].failed, undefined)
  const filled = rig({ have, current: ['官網', 'Linux', 'Play'] })
  await filled.round(0)
  assert.deepEqual(filled.alerts.raised, [])
})

test('#2726 讀版本紀錄有逾時：對方不回應不會一直卡著', async () => {
  const hang = (_url, { signal }) => new Promise((_, reject) => {
    const keep = setInterval(() => {}, 1000)
    signal.addEventListener('abort', () => { clearInterval(keep); reject(signal.reason) })
  })
  await assert.rejects(realReadPlatforms('0.3.9', { fetchImpl: hang, timeoutMs: 20 }), { name: 'TimeoutError' })
  assert.equal(READ_PLATFORMS_TIMEOUT_MS, 15000)
})

test('#2726 實際執行時有給讀版本紀錄的函式', () => {
  assert.equal(typeof realDeps({ state: STATE }).readPlatforms, 'function')
})
