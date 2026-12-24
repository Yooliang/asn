import { isMainScript } from '../build/lib/root.mjs'
import { compareVersions } from './auto_publish_core.mjs'
import { SITE_BASE } from './github_release.mjs'
import { getOnline, retryChecks } from './online_checks.mjs'
import { VERSION_RE } from './site_record_check.mjs'

export const POLL_INTERVAL_MS = 20000
export const WAIT_LIMIT_MS = 25 * 60000
export const POLL_ATTEMPTS = Math.floor(WAIT_LIMIT_MS / POLL_INTERVAL_MS) + 1
export const FETCH_TIMEOUT_MS = 15000
export const LATEST_URL = `${SITE_BASE}/update/latest.json`
const USAGE = '用法：node release/wait_site_latest.mjs --version <版本，例如 0.4.5>'

export async function latestProblems({ version, fetchFn, t, log = () => {} }) {
  const got = await getOnline(fetchFn, LATEST_URL, t, 'text')
  if (got.err) return [got.err]
  let online
  try { online = JSON.parse(got.value)?.version } catch { return ['官網 latest.json 不是合法的 JSON'] }
  if (!VERSION_RE.test(String(online ?? ''))) return [`官網 latest.json 的版號看不懂：${String(online).slice(0, 40)}`]
  const c = compareVersions(online, version)
  if (c < 0) return [`官網 latest.json 還是 ${online}，還沒換成 ${version}`]
  if (c > 0) log(`官網 latest.json 已經是更新的 ${online}，${version} 的紀錄寫下去不會比官網超前`)
  return []
}

export async function waitSiteLatest({ version, fetchFn, now, sleep, log, intervalMs = POLL_INTERVAL_MS, attempts = POLL_ATTEMPTS }) {
  return retryChecks(() => latestProblems({ version, fetchFn, t: now(), log }), { label: '等官網 latest.json', attempts, intervalMs, sleep, log })
}

const timedFetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function main(argv, { fetchFn = timedFetch, now = Date.now, sleep = wait, log = console.log } = {}) {
  const [flag, version, ...rest] = argv
  if (flag !== '--version' || !VERSION_RE.test(version ?? '') || rest.length) { log(USAGE); return 2 }
  log(`等官網 ${LATEST_URL} 換成 ${version}（每 ${POLL_INTERVAL_MS / 1000} 秒看一次，最多等 ${WAIT_LIMIT_MS / 60000} 分鐘）`)
  const r = await waitSiteLatest({ version, fetchFn, now, sleep, log })
  if (r.ok) { log(`官網 latest.json 已對上 ${version}（第 ${r.attempts} 次）：可以寫版本紀錄`); return 0 }
  log(`等了 ${WAIT_LIMIT_MS / 60000} 分鐘，官網 latest.json 還沒換成 ${version}（最後一次：${r.problems[0]}）：這次不寫版本紀錄。請先確認官網部署（site-deploy）跑完且成功，再按 Re-run failed jobs 重跑 site-record。`)
  return 1
}

if (isMainScript(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
