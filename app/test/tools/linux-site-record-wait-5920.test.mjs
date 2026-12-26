import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { loadWorkflow, stepsOf, secretsOf } from '../helpers/workflow-model.mjs'
import { main as waitMain, LATEST_URL, POLL_INTERVAL_MS, POLL_ATTEMPTS, WAIT_LIMIT_MS } from '../../../release/wait_site_latest.mjs'
import { main as recordMain, RETRY_INTERVAL_MS, RETRY_LIMIT } from '../../../release/ci_site_record.mjs'
import { SITE_BASE } from '../../../release/github_release.mjs'
import { RELAY_URL } from '../../../shared/backend-config.mjs'
import { LINUX_PLATFORM, appImageName, linuxUrl, mergeLinuxLatest } from '../../../release/linux_latest_lib.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')
const WORKFLOW = '.github/workflows/asn-release-linux.yml'
const JOB = 'linux-site-record'
const WAIT_LINE = 'node release/wait_site_latest.mjs --version "${TAG#linux-v}" --linux'
const RECORD_LINE = 'node release/ci_site_record.mjs --version "${TAG#linux-v}" --linux'
const WAIT_STEP = [
  '      - name: 等官網 latest.json 換成這一版並有 Linux 項',
  '        env:',
  '          TAG: ${{ github.ref_name }}',
  '        run: |',
  '          set -euo pipefail',
  `          ${WAIT_LINE}`,
  '',
].join('\n')

const VERSION = '9.9.9'
const OLDER = '9.9.8'
const NEWER = '9.10.0'
const KEY = 'k'.repeat(64)

const desktopOnly = version => ({ version, notes: 'x', pub_date: '2026-12-22T00:00:00Z', platforms: { 'windows-x86_64': { signature: 's', url: `${SITE_BASE}/update/ASN_${version}_x64-setup.exe` } } })
const withLinux = (version, url = linuxUrl(version, appImageName(version))) => JSON.parse(mergeLinuxLatest({ latestText: JSON.stringify(desktopOnly(version)), version, signature: 'linux-sig', url }).text)

const startSite = async latestBodies => {
  const seen = { latest: [], writes: [] }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      if (req.method === 'GET' && req.url.startsWith('/site/update/latest.json?t=')) {
        const next = latestBodies[Math.min(seen.latest.length, latestBodies.length - 1)]
        seen.latest.push({ url: req.url, cache: req.headers['cache-control'] })
        res.writeHead(next.status ?? 200, { 'content-type': 'application/json' })
        res.end(typeof next.text === 'string' ? next.text : JSON.stringify(next))
        return
      }
      if (req.method === 'POST' && req.url === '/relay?action=site_record_write') {
        seen.writes.push({ key: req.headers['x-site-record-key'], body: JSON.parse(body) })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, created: true }))
        return
      }
      res.writeHead(404)
      res.end('not found')
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const local = `http://127.0.0.1:${server.address().port}`
  const toLocal = url => {
    if (url.startsWith(`${SITE_BASE}/`)) return `${local}/site${url.slice(SITE_BASE.length)}`
    if (url.startsWith(RELAY_URL)) return `${local}/relay${url.slice(RELAY_URL.length)}`
    throw new Error(`測試沒預期會連到 ${url}`)
  }
  const localFetch = (url, init) => fetch(toLocal(url), init)
  return { seen, localFetch, close: () => new Promise(resolve => server.close(resolve)) }
}

const SCRIPTS = { 'release/wait_site_latest.mjs': waitMain, 'release/ci_site_record.mjs': recordMain }

const runRecordJob = async (src, latestBodies) => {
  const { wf, error } = loadWorkflow(src, WORKFLOW)
  assert.equal(error, undefined)
  const site = await startSite(latestBodies)
  const clock = { t: 1_700_000_000_000 }
  const logs = []
  const deps = {
    fetchFn: site.localFetch,
    fetchImpl: site.localFetch,
    now: () => clock.t,
    sleep: async ms => { clock.t += ms },
    log: m => logs.push(m),
    env: { ASN_SITE_RECORD_KEY: KEY },
  }
  const ran = []
  let code = 0
  try {
    for (const step of stepsOf(wf.jobs[JOB])) {
      if (typeof step.run !== 'string') continue
      const line = step.run.split('\n').map(l => l.trim()).find(l => l.startsWith('node '))
      assert.ok(line, step.run)
      const [, script, ...args] = line.replaceAll('"${TAG#linux-v}"', VERSION).split(/\s+/)
      const fn = SCRIPTS[script]
      assert.ok(fn, `${JOB} 多了一支沒對照的腳本：${script}`)
      ran.push(script)
      code = await fn(args, deps)
      if (code !== 0) break
    }
  } finally {
    await site.close()
  }
  return { code, ran, seen: site.seen, logs: logs.join('\n') }
}

test('#5920 linux-site-record：等待步驟排在寫紀錄之前、只帶標籤不帶 secret，寫紀錄那一步才拿金鑰', () => {
  const { wf } = loadWorkflow(read(WORKFLOW), WORKFLOW)
  const steps = stepsOf(wf.jobs[JOB])
  const lineOf = s => (typeof s.run === 'string' ? s.run.split('\n').map(l => l.trim()).find(l => l.startsWith('node ')) : undefined)
  const wait = steps.findIndex(s => lineOf(s) === WAIT_LINE)
  const write = steps.findIndex(s => lineOf(s) === RECORD_LINE)
  assert.ok(wait >= 0 && write >= 0 && wait < write, `${wait}／${write}`)
  assert.deepEqual(steps[wait].env, { TAG: '${{ github.ref_name }}' })
  assert.deepEqual(secretsOf(steps[wait]), [])
  assert.deepEqual(secretsOf(steps[write]), ['ASN_SITE_RECORD_KEY'])
})

test('#5920 job 時限放得下：等 latest.json 的上限，加上 Linux 寫紀錄等電腦版紀錄的重試上限，再留 5 分鐘', () => {
  const { wf } = loadWorkflow(read(WORKFLOW), WORKFLOW)
  const timeout = Number(wf.jobs[JOB]['timeout-minutes'])
  const minutes = (WAIT_LIMIT_MS + RETRY_LIMIT * RETRY_INTERVAL_MS) / 60000
  assert.ok(minutes + 5 <= timeout, `${minutes}／${timeout}`)
})

test('#5920 照 linux-site-record 的步驟順序實跑：latest.json 版號未到，等滿上限就失敗、不寫紀錄', async () => {
  const r = await runRecordJob(read(WORKFLOW), [desktopOnly(OLDER)])
  assert.equal(r.code, 1)
  assert.deepEqual(r.ran, ['release/wait_site_latest.mjs'])
  assert.equal(r.seen.latest.length, POLL_ATTEMPTS)
  assert.equal(r.seen.writes.length, 0)
  assert.match(r.logs, /這次不寫版本紀錄/)
  assert.match(r.logs, /重跑 linux-site-record/)
})

test('#5920 latest.json 已是這一版、卻還沒有 Linux 項（電腦版先部署過）：照樣等，等不到就不寫紀錄', async () => {
  const r = await runRecordJob(read(WORKFLOW), [desktopOnly(VERSION)])
  assert.equal(r.code, 1)
  assert.equal(r.seen.writes.length, 0)
  assert.match(r.logs, new RegExp(`還沒有 ${LINUX_PLATFORM} 項`))
})

test('#5920 Linux 項的網址不是這一版的 AppImage 也不算對上', async () => {
  const r = await runRecordJob(read(WORKFLOW), [withLinux(VERSION, linuxUrl(OLDER, appImageName(OLDER)))])
  assert.equal(r.code, 1)
  assert.equal(r.seen.writes.length, 0)
  assert.match(r.logs, /網址不是 9\.9\.9 的 AppImage/)
})

test('#5920 官網部署跑完、Linux 項出現才寫紀錄；每次都帶 ?t= 與不快取標頭', async () => {
  const r = await runRecordJob(read(WORKFLOW), [desktopOnly(OLDER), desktopOnly(VERSION), { status: 503, text: 'busy' }, withLinux(VERSION)])
  assert.equal(r.code, 0)
  assert.deepEqual(r.ran, ['release/wait_site_latest.mjs', 'release/ci_site_record.mjs'])
  assert.equal(r.seen.latest.length, 4)
  for (const x of r.seen.latest) assert.equal(x.cache, 'no-cache')
  assert.equal(new Set(r.seen.latest.map(x => x.url)).size, 4)
  assert.deepEqual(r.seen.writes, [{ key: KEY, body: { version: VERSION, platforms: ['Linux'] } }])
})

test('#5920 官網已經是更新的版號就算對上（那時這一版的 Linux 項不會再出現，等下去只會逾時）', async () => {
  const r = await runRecordJob(read(WORKFLOW), [desktopOnly(NEWER)])
  assert.equal(r.code, 0)
  assert.equal(r.seen.latest.length, 1)
  assert.equal(r.seen.writes.length, 1)
  assert.match(r.logs, /更新的 9\.10\.0/)
})

test('#5920 電腦版不帶 --linux：latest.json 沒有 Linux 項照樣算對上；--linux 後面多帶東西是用法錯', async () => {
  const site = await startSite([desktopOnly(VERSION)])
  const deps = { fetchFn: site.localFetch, now: () => 1, sleep: async () => {}, log: () => {} }
  try {
    assert.equal(await waitMain(['--version', VERSION], deps), 0)
    assert.equal(site.seen.latest.length, 1)
    for (const argv of [['--version', VERSION, '--linux', 'x'], ['--version', VERSION, '--Linux'], ['--linux', '--version', VERSION], ['--version', '--linux']]) {
      assert.equal(await waitMain(argv, deps), 2, argv.join(' '))
    }
    assert.equal(site.seen.latest.length, 1)
  } finally {
    await site.close()
  }
  assert.equal(LATEST_URL, `${SITE_BASE}/update/latest.json`)
  assert.equal(POLL_ATTEMPTS, Math.floor(WAIT_LIMIT_MS / POLL_INTERVAL_MS) + 1)
})

test('#5920 拿掉等待步驟、或把它挪到寫紀錄之後，紀錄就會在 Linux 項上線前寫下去（守門要擋的情形）', async () => {
  const src = read(WORKFLOW)
  const at = src.indexOf(`\n  ${JOB}:\n`)
  assert.ok(at > 0 && src.indexOf(WAIT_STEP, at) > at, '找不到等待步驟')
  const removed = src.slice(0, at) + src.slice(at).replace(`${WAIT_STEP}\n`, '')
  for (const [label, bad] of [['拿掉', removed], ['挪到後面', `${removed}\n${WAIT_STEP}`]]) {
    const r = await runRecordJob(bad, [desktopOnly(VERSION)])
    assert.equal(r.seen.writes.length, 1, label)
  }
})
