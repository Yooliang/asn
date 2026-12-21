import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildRequest, check, DEFAULT_THRESHOLD, missingConfig, parseThreshold, parseUsage, verdict, windowFor } from '../../../ci/relay-usage-daily.mjs'
import { secretUsageProblems, allowedSecrets } from '../helpers/workflow-secrets.mjs'

const FILE = '.github/workflows/asn-relay-usage-daily.yml'

const payload = rows => ({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: rows }] } } })
const env = {
  CLOUDFLARE_ANALYTICS_TOKEN: 'test-token',
  CLOUDFLARE_ACCOUNT_ID: 'acct',
  ASN_RELAY_WORKER_NAME: 'relay-worker',
}
const nowMs = Date.parse('2026-12-20T16:30:00Z')

test('#5115 窗口：台北時間 00:30 跑，查前一個台北曆日', () => {
  assert.deepEqual(windowFor(nowMs), {
    date: '2026-12-20',
    startIso: '2026-12-19T16:00:00.000Z',
    endIso: '2026-12-20T15:59:59.999Z',
  })
  assert.equal(windowFor(Date.parse('2026-01-01T00:30:00+08:00')).date, '2025-12-31')
})

test('#5115 門檻：沒設用 260,000，設壞了丟錯不靜默', () => {
  assert.equal(DEFAULT_THRESHOLD, 260_000)
  assert.equal(parseThreshold(undefined), 260_000)
  assert.equal(parseThreshold('1000'), 1000)
  assert.throws(() => parseThreshold('abc'), /不是正整數/)
  assert.throws(() => parseThreshold('0'), /不是正整數/)
})

test('#5115 缺設定：逐一點名缺哪個', () => {
  assert.deepEqual(missingConfig({}), ['CLOUDFLARE_ANALYTICS_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'ASN_RELAY_WORKER_NAME'])
  assert.deepEqual(missingConfig(env), [])
})

test('#5115 查詢：只查入口那支 Worker、窗口照傳入', () => {
  const request = buildRequest({ accountId: 'acct', scriptName: 'relay-worker', startIso: 's', endIso: 'e' })
  assert.match(request.query, /workersInvocationsAdaptive/)
  assert.match(request.query, /scriptName: \$scriptName/)
  assert.deepEqual(request.variables, { accountTag: 'acct', scriptName: 'relay-worker', start: 's', end: 'e' })
})

test('#5115 加總：多列 sum.requests 相加；空清單算讀不到，不靜默當 0', () => {
  assert.equal(parseUsage(payload([{ sum: { requests: 10 } }, { sum: { requests: 5 } }])), 15)
  assert.throws(() => parseUsage(payload([])), /查不到這支 Worker/)
})

test('#5115 讀不到：錯誤回應、形狀不對、數字不對都丟錯', () => {
  assert.throws(() => parseUsage({ errors: [{ message: 'nope' }] }), /Cloudflare 回錯誤：nope/)
  assert.throws(() => parseUsage({ data: { viewer: { accounts: [] } } }), /找不到這個帳號/)
  assert.throws(() => parseUsage(payload([{ sum: {} }])), /不是正常數字/)
  assert.throws(() => parseUsage(null), /找不到這個帳號/)
})

test('#5115 判定：等於門檻不算超過，多一次就算', () => {
  assert.equal(verdict({ date: '2026-12-20', requests: 260_000, threshold: 260_000 }).over, false)
  const over = verdict({ date: '2026-12-20', requests: 260_001, threshold: 260_000 })
  assert.equal(over.over, true)
  assert.match(over.line, /260,001 次，超過每日門檻 260,000 次/)
})

test('#5115 整條：未超過回 0、超過回 2、缺設定與 API 失敗回 3 且講明', async () => {
  const okFetch = rows => async () => ({ ok: true, json: async () => payload(rows) })
  assert.equal((await check({ env, nowMs, fetchFn: okFetch([{ sum: { requests: 1 } }]) })).exitCode, 0)
  const over = await check({ env, nowMs, fetchFn: okFetch([{ sum: { requests: 300_000 } }]) })
  assert.equal(over.exitCode, 2)
  assert.match(over.line, /2026-12-20/)
  const missing = await check({ env: {}, nowMs, fetchFn: okFetch([]) })
  assert.equal(missing.exitCode, 3)
  assert.match(missing.line, /還沒設定 CLOUDFLARE_ANALYTICS_TOKEN/)
  const httpFail = await check({ env, nowMs, fetchFn: async () => ({ ok: false, status: 403 }) })
  assert.equal(httpFail.exitCode, 3)
  assert.match(httpFail.line, /HTTP 403/)
  const thrown = await check({ env, nowMs, fetchFn: async () => { throw new Error('network down') } })
  assert.equal(thrown.exitCode, 3)
  assert.match(thrown.line, /network down/)
})

test('#5115 workflow：每天台北 00:30 跑、金鑰只從 secret 讀、異常留言 #5115', () => {
  const raw = fs.readFileSync(new URL(`../../../${FILE}`, import.meta.url), 'utf8')
  const workflow = raw
  assert.deepEqual(secretUsageProblems(raw, allowedSecrets(FILE)), [])
  assert.match(workflow, /cron: '30 16 \* \* \*'/)
  assert.match(workflow, /secrets\.CLOUDFLARE_ANALYTICS_TOKEN/)
  assert.match(workflow, /vars\.CLOUDFLARE_ACCOUNT_ID/)
  assert.match(workflow, /vars\.ASN_RELAY_WORKER_NAME/)
  assert.match(workflow, /gh issue comment 5115/)
  assert.match(workflow, /node ci\/relay-usage-daily\.mjs/)
})

test('#5115 workflow：node 回非 0 也走得到留言，set +e 釘在 node 前且不被 -e 蓋掉', () => {
  const raw = fs.readFileSync(new URL(`../../../${FILE}`, import.meta.url), 'utf8')
  const lines = raw.split('\n').map(line => line.trim())
  const setPlusE = lines.indexOf('set +e')
  const nodeLine = lines.findIndex(line => line.includes('node ci/relay-usage-daily.mjs'))
  assert.ok(setPlusE >= 0 && setPlusE < nodeLine, 'set +e 要在 node 之前，GitHub 預設 bash -e 才不會在 node 回非 0 時整步結束')
  assert.equal(lines[nodeLine], 'line="$(node ci/relay-usage-daily.mjs)"', 'node 那行不准加 || true 之類把結束碼吞掉的寫法')
  assert.equal(lines[nodeLine + 1], 'code=$?', 'code 要緊貼 node 那行，中間插指令會蓋掉結束碼')
  assert.ok(lines.findIndex(line => line.includes('gh issue comment 5115')) > nodeLine, '留言要在 node 之後')
  assert.ok(!lines.some(line => /^set\s+-[a-z]*e/.test(line) || line.includes('errexit')), '不准再開 -e／errexit 蓋掉 set +e')
  assert.ok(lines.includes('shell: bash'), 'shell 恰釘 bash，不帶 -e 參數')
  assert.ok(!lines.some(line => /^shell:/.test(line) && line !== 'shell: bash'), 'shell 不准改成帶 -e 的寫法')
})
