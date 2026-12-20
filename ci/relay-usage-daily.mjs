import { isMainScript } from '../build/lib/root.mjs'

export const DEFAULT_THRESHOLD = 260_000
export const ISSUE = 5115
const TAIPEI_OFFSET_MS = 8 * 3_600_000
const DAY_MS = 86_400_000

export function windowFor(nowMs) {
  const taipeiNow = new Date(nowMs + TAIPEI_OFFSET_MS)
  const taipeiTodayStartUtc = Date.UTC(taipeiNow.getUTCFullYear(), taipeiNow.getUTCMonth(), taipeiNow.getUTCDate()) - TAIPEI_OFFSET_MS
  const startMs = taipeiTodayStartUtc - DAY_MS
  const date = new Date(startMs + TAIPEI_OFFSET_MS).toISOString().slice(0, 10)
  return { date, startIso: new Date(startMs).toISOString(), endIso: new Date(startMs + DAY_MS - 1).toISOString() }
}

export function parseThreshold(raw) {
  if (raw === undefined || raw === '') return DEFAULT_THRESHOLD
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) throw new Error(`門檻設定不是正整數：${raw}`)
  return value
}

export function missingConfig(env) {
  const needed = [
    ['CLOUDFLARE_ANALYTICS_TOKEN', env.CLOUDFLARE_ANALYTICS_TOKEN],
    ['CLOUDFLARE_ACCOUNT_ID', env.CLOUDFLARE_ACCOUNT_ID],
    ['ASN_RELAY_WORKER_NAME', env.ASN_RELAY_WORKER_NAME],
  ]
  return needed.filter(([, value]) => !value).map(([name]) => name)
}

export function buildRequest({ accountId, scriptName, startIso, endIso }) {
  return {
    query: 'query ($accountTag: string, $scriptName: string, $start: string, $end: string) { viewer { accounts(filter: { accountTag: $accountTag }) { workersInvocationsAdaptive(limit: 10000, filter: { scriptName: $scriptName, datetime_geq: $start, datetime_leq: $end }) { sum { requests }}}}}',
    variables: { accountTag: accountId, scriptName, start: startIso, end: endIso },
  }
}

export function parseUsage(payload) {
  if (Array.isArray(payload?.errors) && payload.errors.length) {
    throw new Error(`Cloudflare 回錯誤：${ String(payload.errors[0]?.message ?? '未知錯誤').slice(0, 200)}`)
  }
  const accounts = payload?.data?.viewer?.accounts
  if (!Array.isArray(accounts) || accounts.length !== 1) throw new Error('Cloudflare 回應裡找不到這個帳號的資料')
  const rows = accounts[0]?.workersInvocationsAdaptive
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('Cloudflare 查不到這支 Worker 的請求量（名字可能寫錯，或那天真的沒有請求）')
  let requests = 0
  for (const row of rows) {
    const value = row?.sum?.requests
    if (!Number.isFinite(value) || value < 0) throw new Error('Cloudflare 回應裡的請求量不是正常數字')
    requests += value
  }
  return requests
}

export function verdict({ date, requests, threshold }) {
  const over = requests > threshold
  const line = over
    ? `【入口請求量】${date}（台北時間）入口 Worker 請求 ${ requests.toLocaleString('en-US')} 次，超過每日門檻 ${ threshold.toLocaleString('en-US')} 次（#${ISSUE}）。`
    : `【入口請求量】${date}（台北時間）入口 Worker 請求 ${ requests.toLocaleString('en-US')} 次，門檻 ${ threshold.toLocaleString('en-US')} 次，未超過。`
  return { over, line }
}

export async function check({ env, nowMs, fetchFn }) {
  const missing = missingConfig(env)
  if (missing.length) return { exitCode: 3, line: `【入口請求量】讀不到：還沒設定 ${ missing.join('、')}（#${ISSUE}）。`}
  try {
    const threshold = parseThreshold(env.ASN_RELAY_DAILY_THRESHOLD)
    const window = windowFor(nowMs)
    const response = await fetchFn('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.CLOUDFLARE_ANALYTICS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildRequest({
        accountId: env.CLOUDFLARE_ACCOUNT_ID,
        scriptName: env.ASN_RELAY_WORKER_NAME,
        startIso: window.startIso,
        endIso: window.endIso,
      })),
    })
    if (!response.ok) throw new Error(`Cloudflare 回 HTTP ${response.status}`)
    const requests = parseUsage(await response.json())
    const result = verdict({ date: window.date, requests, threshold })
    return { exitCode: result.over ? 2 : 0, line: result.line }
  } catch (error) {
    return { exitCode: 3, line: `【入口請求量】讀不到：${ String(error?.message ?? error).slice(0, 300) }（#${ISSUE}）。`}
  }
}

if (isMainScript(import.meta.url)) {
  const result = await check({ env: process.env, nowMs: Date.now(), fetchFn: fetch })
  console.log(result.line)
  process.exitCode = result.exitCode
}
