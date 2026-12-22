import { isMainScript } from '../build/lib/root.mjs'
import { compareVersions } from './auto_publish_core.mjs'
import { SITE_BASE } from './github_release.mjs'
import { getOnline, retryChecks } from './online_checks.mjs'
import { VERSION_RE } from './site_record_check.mjs'
import { LINUX_PLATFORM, appImageName, linuxUrl } from './linux_latest_lib.mjs'

export const POLL_INTERVAL_MS = 20000
export const WAIT_LIMIT_MS = 25 * 60000
export const POLL_ATTEMPTS = Math.floor(WAIT_LIMIT_MS / POLL_INTERVAL_MS) + 1
export const FETCH_TIMEOUT_MS = 15000
export const LATEST_URL = `${SITE_BASE}/update/latest.json`
const USAGE = '用法：node release/wait_site_latest.mjs --version <版本，例如 0.4.5> [--linux]'

const linuxEntryProblem = (latest, version) => {
  const entry = latest.platforms?.[LINUX_PLATFORM]
  const want = linuxUrl(version, appImageName(version))
  if (!entry || typeof entry !== 'object') return `官網 latest.json 已是 ${version}，但還沒有 ${LINUX_PLATFORM} 項`
  if (entry.url !== want) return `官網 latest.json 的 ${LINUX_PLATFORM} 項網址不是 ${version} 的 AppImage：${String(entry.url).slice(0, 120)}`
  return ''
}

export async function latestProblems({ version, linux = false, fetchFn, t, log = () => {} }) {
  const got = await getOnline(fetchFn, LATEST_URL, t, 'text')
  if (got.err) return [got.err]
  let latest
  try { latest = JSON.parse(got.value) } catch { return ['官網 latest.json 不是合法的 JSON'] }
  const online = latest?.version
  if (!VERSION_RE.test(String(online ?? ''))) return [`官網 latest.json 的版號看不懂：${String(online).slice(0, 40)}`]
  const c = compareVersions(online, version)
  if (c < 0) return [`官網 latest.json 還是 ${online}，還沒換成 ${version}`]
  if (c > 0) { log(`官網 latest.json 已經是更新的 ${online}，${version} 的紀錄寫下去不會比官網超前`); return [] }
  const problem = linux ? linuxEntryProblem(latest, version) : ''
  return problem ? [problem] : []
}

export async function waitSiteLatest({ version, linux = false, fetchFn, now, sleep, log, intervalMs = POLL_INTERVAL_MS, attempts = POLL_ATTEMPTS }) {
  return retryChecks(() => latestProblems({ version, linux, fetchFn, t: now(), log }), { label: '等官網 latest.json', attempts, intervalMs, sleep, log })
}

const timedFetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function main(argv, { fetchFn = timedFetch, now = Date.now, sleep = wait, log = console.log } = {}) {
  const [flag, version, mode, ...rest] = argv
  const linux = mode === '--linux'
  if (flag !== '--version' || !VERSION_RE.test(version ?? '') || (mode !== undefined && !linux) || rest.length) { log(USAGE); return 2 }
  const target = linux ? `${version}（含 ${LINUX_PLATFORM} 項）` : version
  const job = linux ? 'linux-site-record' : 'site-record'
  log(`等官網 ${LATEST_URL} 換成 ${target}（每 ${POLL_INTERVAL_MS / 1000} 秒看一次，最多等 ${WAIT_LIMIT_MS / 60000} 分鐘）`)
  const r = await waitSiteLatest({ version, linux, fetchFn, now, sleep, log })
  if (r.ok) { log(`官網 latest.json 已對上 ${target}（第 ${r.attempts} 次）：可以寫版本紀錄`); return 0 }
  log(`等了 ${WAIT_LIMIT_MS / 60000} 分鐘，官網 latest.json 還沒換成 ${target}（最後一次：${r.problems[0]}）：這次不寫版本紀錄。請先確認官網部署（site-deploy）跑完且成功，再按 Re-run failed jobs 重跑 ${job}。`)
  return 1
}

if (isMainScript(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
