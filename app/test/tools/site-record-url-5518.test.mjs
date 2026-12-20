import test from 'node:test'
import assert from 'node:assert/strict'
import { main, recordBase, writeRecord, RETRY_INTERVAL_MS } from '../../../release/ci_site_record.mjs'
import { RELAY_URL } from '../../../shared/backend-config.mjs'

const KEY = 'k'.repeat(64)
const DIRECT = 'https://direct.example.test/fn/site'
const reply = (status, body) => ({ ok: status === 200, status, text: async () => JSON.stringify(body) })

const run = async (env, replies = [[200, { ok: true, created: true }]]) => {
  const urls = []
  const logs = []
  const sleeps = []
  const code = await main(['--version', '9.9.9', '--linux'], {
    env: { ASN_SITE_RECORD_KEY: KEY, ...env },
    fetchImpl: async url => { urls.push(url); return reply(...replies[Math.min(urls.length - 1, replies.length - 1)]) },
    sleep: async ms => { sleeps.push(ms) },
    log: m => logs.push(m),
  })
  return { code, urls, sleeps, logs: logs.join('\n') }
}

test('#5518 沒設 ASN_SITE_RECORD_URL（含空字串、只有空白）：網址維持預設入口', async () => {
  for (const env of [{}, { ASN_SITE_RECORD_URL: '' }, { ASN_SITE_RECORD_URL: '   ' }]) {
    const r = await run(env)
    assert.equal(r.code, 0)
    assert.deepEqual(r.urls, [`${RELAY_URL}?action=site_record_write`])
  }
  assert.equal(recordBase(undefined), RELAY_URL)
})

test('#5518 設了合法網址：請求打到該網址加 ?action=site_record_write，前後空白會去掉', async () => {
  for (const raw of [DIRECT, `  ${DIRECT}\n`]) {
    const r = await run({ ASN_SITE_RECORD_URL: raw })
    assert.equal(r.code, 0)
    assert.deepEqual(r.urls, [`${DIRECT}?action=site_record_write`])
  }
})

test('#5518 writeRecord 由 options 注入 base；沒給就用預設入口', async () => {
  const urls = []
  const fetchImpl = async url => { urls.push(url); return reply(200, { ok: true }) }
  await writeRecord({ version: '1.0.0' }, { key: KEY, fetchImpl, base: DIRECT })
  await writeRecord({ version: '1.0.0' }, { key: KEY, fetchImpl })
  assert.deepEqual(urls, [`${DIRECT}?action=site_record_write`, `${RELAY_URL}?action=site_record_write`])
})

test('#5518 格式不合的網址：不送出請求、回 1、日誌說清楚', async () => {
  for (const raw of ['http://direct.example.test/fn', 'https://direct.example.test/a b', 'https://direct.example.test/fn?x=1', 'https://direct.example.test/fn#top', 'direct.example.test/fn', 'https://']) {
    const r = await run({ ASN_SITE_RECORD_URL: raw })
    assert.deepEqual([r.code, r.urls.length], [1, 0], raw)
    assert.match(r.logs, /ASN_SITE_RECORD_URL 格式不對/)
    assert.doesNotMatch(r.logs, new RegExp(KEY))
  }
})

test('#5518 改走直連網址時，重試與 recordMissing 行為不變', async () => {
  const missing = [400, { error: 'missing_fields' }]
  const r = await run({ ASN_SITE_RECORD_URL: DIRECT }, [missing, [200, { ok: true, created: false }]])
  assert.deepEqual([r.code, r.urls.length, r.sleeps], [0, 2, [RETRY_INTERVAL_MS]])
  assert.ok(r.urls.every(u => u === `${DIRECT}?action=site_record_write`))
  const denied = await run({ ASN_SITE_RECORD_URL: DIRECT }, [[401, { error: 'unauthorized' }]])
  assert.deepEqual([denied.code, denied.urls.length, denied.sleeps.length], [1, 1, 0])
})
