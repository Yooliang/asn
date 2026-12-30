import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadWorkflow, stepsOf } from '../helpers/workflow-model.mjs'
import { main as waitMain, LATEST_URL, POLL_INTERVAL_MS, POLL_ATTEMPTS, WAIT_LIMIT_MS, FETCH_TIMEOUT_MS } from '../../../release/wait_site_latest.mjs'
import { main as recordMain } from '../../../release/ci_site_record.mjs'
import { SITE_BASE } from '../../../release/github_release.mjs'
import { compareVersions } from '../../../release/auto_publish_core.mjs'
import { draftFromChangelog, changelogSections } from '../../../release/site_record_check.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const WORKFLOW = '.github/workflows/asn-release.yml'
const JOB = 'site-record'

const changelog = read('app/CHANGELOG.md')
const VERSION = changelogSections(changelog)[0].version
const { draft } = draftFromChangelog({ changelog, commit: 'e60016bc', version: VERSION })
const OLDER = '0.0.1'
const NEWER = '9999.0.0'
const WAIT_STEP = [
  '      - name: 等官網 latest.json 換成這一版',
  '        env:',
  '          TAG: ${{ github.ref_name }}',
  '        run: |',
  '          set -euo pipefail',
  '          node release/wait_site_latest.mjs --version "${TAG#v}"',
  '',
].join('\n')

const reply = (status, text) => ({ ok: status >= 200 && status < 300, status, text: async () => text, body: { cancel: async () => {} } })
const latestReply = version => reply(200, JSON.stringify({ version, notes: 'x', platforms: {} }))

const fakeSite = latestReplies => {
  const clock = { t: 1_700_000_000_000 }
  const seen = { latest: [], writes: [], sleeps: [], logs: [] }
  const fetchFn = async (url, init) => {
    if (url.startsWith(`${LATEST_URL}?`)) {
      const next = latestReplies[Math.min(seen.latest.length, latestReplies.length - 1)]
      seen.latest.push({ url, init })
      if (next instanceof Error) throw next
      return next
    }
    seen.writes.push({ url, init })
    return reply(200, JSON.stringify({ ok: true, created: true }))
  }
  const deps = {
    fetchFn,
    now: () => clock.t,
    sleep: async ms => { seen.sleeps.push(ms); clock.t += ms },
    log: m => seen.logs.push(m),
  }
  return { deps, seen, clock }
}

test('#5893 測試用的版號前後關係成立', () => {
  assert.ok(compareVersions(OLDER, VERSION) < 0 && compareVersions(NEWER, VERSION) > 0)
})

test('#5893 官網 latest.json 版號還沒到就一直等，換成這一版就成功', async () => {
  const { deps, seen } = fakeSite([latestReply(OLDER), latestReply(OLDER), latestReply(OLDER), latestReply(VERSION)])
  const code = await waitMain(['--version', VERSION], deps)
  assert.equal(code, 0)
  assert.equal(seen.latest.length, 4)
  assert.deepEqual(seen.sleeps, [POLL_INTERVAL_MS, POLL_INTERVAL_MS, POLL_INTERVAL_MS])
  assert.match(seen.logs.join('\n'), new RegExp(`還是 ${OLDER.replaceAll('.', '\\.')}`))
})

test('#6882 官網剛好只落後一版（只差一個修訂號、跨到下一個次版號）也要等', async () => {
  for (const [online, version] of [['0.4.4', '0.4.5'], ['0.4.9', '0.4.10'], ['0.4.15', '0.5.0']]) {
    const { deps, seen } = fakeSite([latestReply(online), latestReply(version)])
    assert.equal(await waitMain(['--version', version], deps), 0, version)
    assert.deepEqual(seen.sleeps, [POLL_INTERVAL_MS], `${online} → ${version} 要多等一次`)
  }
})

test('#5893 每次都帶 ?t= 與不快取標頭，網址取自 SITE_BASE，不另寫一份', async () => {
  const { deps, seen, clock } = fakeSite([latestReply(OLDER), latestReply(VERSION)])
  const start = clock.t
  assert.equal(await waitMain(['--version', VERSION], deps), 0)
  assert.equal(LATEST_URL, `${SITE_BASE}/update/latest.json`)
  assert.deepEqual(seen.latest.map(x => x.url), [`${LATEST_URL}?t=${start}`, `${LATEST_URL}?t=${start + POLL_INTERVAL_MS}`])
  for (const x of seen.latest) assert.equal(x.init.headers['cache-control'], 'no-cache')
  assert.ok(FETCH_TIMEOUT_MS < POLL_INTERVAL_MS)
})

test('#5893 逾時就失敗：等滿上限、總等待不超過上限，訊息講白話說不寫紀錄', async () => {
  const { deps, seen, clock } = fakeSite([latestReply(OLDER)])
  const start = clock.t
  const code = await waitMain(['--version', VERSION], deps)
  assert.equal(code, 1)
  assert.equal(seen.latest.length, POLL_ATTEMPTS)
  assert.equal(seen.sleeps.length, POLL_ATTEMPTS - 1)
  assert.ok(clock.t - start <= WAIT_LIMIT_MS, `${clock.t - start}`)
  assert.ok(clock.t - start + POLL_INTERVAL_MS > WAIT_LIMIT_MS, `${clock.t - start}`)
  assert.match(seen.logs.at(-1), /這次不寫版本紀錄/)
  assert.match(seen.logs.at(-1), /Re-run failed jobs/)
})

test('#5893 回應壞掉或不是 200 時照樣等下去，不會崩潰', async () => {
  const bad = [
    new Error('連線被重設'),
    reply(500, 'oops'),
    reply(404, 'not found'),
    reply(200, '<html>維護中</html>'),
    reply(200, JSON.stringify({ notes: 'x' })),
    reply(200, JSON.stringify({ version: 'v1' })),
    reply(200, 'null'),
  ]
  const { deps, seen } = fakeSite([...bad, latestReply(VERSION)])
  const code = await waitMain(['--version', VERSION], deps)
  assert.equal(code, 0)
  assert.equal(seen.latest.length, bad.length + 1)
  assert.equal(seen.sleeps.length, bad.length)
  const logs = seen.logs.join('\n')
  for (const m of [/連不上/, /HTTP 500/, /HTTP 404/, /不是合法的 JSON/, /版號看不懂/]) assert.match(logs, m)
})

test('#5893 官網已經是更新的版號也算對上（重跑舊版的 site-record 不會卡死）', async () => {
  const { deps, seen } = fakeSite([latestReply(NEWER)])
  assert.equal(await waitMain(['--version', VERSION], deps), 0)
  assert.equal(seen.sleeps.length, 0)
  assert.match(seen.logs.join('\n'), /更新的/)
})

test('#5893 用法錯回 2，不連官網', async () => {
  for (const argv of [[], ['--version'], ['--version', 'v1.2.3'], ['--version', '1.2'], ['--version', VERSION, 'x'], ['--tag', VERSION]]) {
    const { deps, seen } = fakeSite([latestReply(VERSION)])
    assert.equal(await waitMain(argv, deps), 2, argv.join(' '))
    assert.equal(seen.latest.length, 0)
  }
})

test('#5893 等待上限放得進 site-record 的 job 時限，也蓋得住 site-deploy 平常排隊的時間', () => {
  const { wf } = loadWorkflow(read(WORKFLOW), WORKFLOW)
  const timeout = Number(wf.jobs[JOB]['timeout-minutes'])
  const minutes = WAIT_LIMIT_MS / 60000
  assert.ok(minutes >= 20, `${minutes}`)
  assert.ok(minutes + 5 <= timeout, `${minutes}／${timeout}`)
  assert.equal(POLL_ATTEMPTS, Math.floor(WAIT_LIMIT_MS / POLL_INTERVAL_MS) + 1)
})

const SCRIPTS = { 'release/wait_site_latest.mjs': waitMain, 'release/ci_site_record.mjs': recordMain }

const runRecordJob = async (src, latestReplies) => {
  const { wf, error } = loadWorkflow(src, WORKFLOW)
  assert.equal(error, undefined)
  const { deps, seen } = fakeSite(latestReplies)
  const ran = []
  for (const step of stepsOf(wf.jobs[JOB])) {
    if (typeof step.run !== 'string') continue
    const line = step.run.split('\n').map(l => l.trim()).find(l => l.startsWith('node '))
    assert.ok(line, step.run)
    const [, script, ...args] = line.replaceAll('"${TAG#v}"', VERSION).split(/\s+/)
    const fn = SCRIPTS[script]
    assert.ok(fn, `site-record 多了一支沒對照的腳本：${script}`)
    ran.push(script)
    const code = await fn(args, { ...deps, fetchImpl: deps.fetchFn, env: { ASN_SITE_RECORD_KEY: 'k'.repeat(64) }, readFile: () => JSON.stringify(draft) })
    if (code !== 0) return { code, ran, seen }
  }
  return { code: 0, ran, seen }
}

test('#5893 照 asn-release.yml 的 site-record 步驟順序跑：latest.json 版號未到就不寫紀錄', async () => {
  const lag = await runRecordJob(read(WORKFLOW), [latestReply(OLDER)])
  assert.equal(lag.code, 1)
  assert.deepEqual(lag.ran, ['release/wait_site_latest.mjs'])
  assert.equal(lag.seen.writes.length, 0)

  const live = await runRecordJob(read(WORKFLOW), [latestReply(OLDER), latestReply(VERSION)])
  assert.equal(live.code, 0)
  assert.deepEqual(live.ran, ['release/wait_site_latest.mjs', 'release/ci_site_record.mjs'])
  assert.equal(live.seen.writes.length, 1)
  assert.match(live.seen.writes[0].url, /action=site_record_write/)
})

test('#5893 拿掉等待步驟、或把它挪到寫紀錄之後，紀錄就會在 latest.json 上線前寫下去（上一支守門會紅的情形）', async () => {
  const src = read(WORKFLOW)
  const at = src.indexOf(`\n  ${JOB}:\n`)
  assert.ok(at > 0 && src.indexOf(WAIT_STEP, at) > at, '找不到等待步驟')
  const removed = src.slice(0, at) + src.slice(at).replace(`${WAIT_STEP}\n`, '')
  const moved = `${removed}\n${WAIT_STEP}`
  for (const [label, bad] of [['拿掉', removed], ['挪到後面', moved]]) {
    const r = await runRecordJob(bad, [latestReply(OLDER)])
    assert.equal(r.seen.writes.length, 1, label)
  }
})
