import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { getOnline, retryChecks, sameTextProblems } from '../release/online_checks.mjs'
import { RELAY_URL } from '../shared/backend-config.mjs'
import { DEPLOYED_FILE } from '../ci/demo_deploy.mjs'
import { DIST, LIST_PAGE } from './build.mjs'
import { hostingHeaders, readHosting } from './serve.mjs'
import { compareSignoff, readSignoff, scanHtmlSinks, unsignedEntries } from './html-signoff.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

export const WEBAPP_SITE = 'asn-message'
export const WEBAPP_PROJECT = 'asnmessenger'
export const WEBAPP_BASES = Object.freeze(['https://asn-message.web.app', 'https://web.myasn.app'])
export const RC_FILE = path.join(here, '.firebaserc')
export const CSP_KEY = 'Content-Security-Policy'
const SHA_RE = /^[0-9a-f]{40}$/

export const parsePolicy = value => {
  const out = new Map()
  const dup = []
  for (const part of String(value).split(';').map(s => s.trim()).filter(Boolean)) {
    const [name, ...src] = part.split(/\s+/)
    const key = name.toLowerCase()
    if (out.has(key)) dup.push(key)
    out.set(key, src)
  }
  return { directives: out, dup }
}

export const SCRIPT_SRC = "'self' 'wasm-unsafe-eval'"

export const policyProblems = (value, relay = RELAY_URL, { connectExtra = [] } = {}) => {
  if (typeof value !== 'string' || !value.trim()) return ['沒有安全政策']
  const host = new URL(relay).host
  const { directives, dup } = parsePolicy(value)
  const problems = dup.map(d => `安全政策的 ${d} 寫了兩次`)
  if ((directives.get('script-src') ?? []).join(' ') !== SCRIPT_SRC) problems.push(`script-src 要只有 ${SCRIPT_SRC}，現在是「${(directives.get('script-src') ?? []).join(' ')}」`)
  if (/'unsafe-eval'/i.test(value)) problems.push('安全政策不能有 unsafe-eval')
  const connect = [...(directives.get('connect-src') ?? [])].sort()
  const want = [`https://${host}`, `wss://${host}`, ...connectExtra].sort()
  if (connect.join(' ') !== want.join(' ')) problems.push(`connect-src 只能有 ${want.join(' 與 ')}，現在是「${connect.join(' ')}」`)
  return problems
}

export const hostingPolicy = hosting => hostingHeaders(hosting).find(h => h.key === CSP_KEY)?.value

export const hostingProblems = ({ hosting, rc, dist = DIST, siteDir = here }) => {
  const problems = []
  if (!hosting || typeof hosting !== 'object') return ['firebase.json 沒有 hosting']
  if (hosting.site !== WEBAPP_SITE) problems.push(`firebase.json 的站台要是 ${WEBAPP_SITE}，現在是 ${hosting.site ?? '（沒寫）'}`)
  if (typeof hosting.public !== 'string' || path.resolve(siteDir, hosting.public) !== path.resolve(dist)) problems.push(`firebase.json 的 public 要指到建置的輸出資料夾 ${path.basename(dist)}，現在是 ${hosting.public ?? '（沒寫）'}`)
  const listOf = key => (hosting[key] === undefined ? [] : Array.isArray(hosting[key]) ? hosting[key].filter(r => r && typeof r === 'object') : null)
  const rewrites = listOf('rewrites'), redirects = listOf('redirects')
  if (rewrites === null) problems.push('firebase.json 的 rewrites 要是清單')
  else if (rewrites.find(r => r.source === '/')?.destination !== `/${LIST_PAGE}`) problems.push(`firebase.json 要把根網址改寫到 /${LIST_PAGE}（不轉址，網址列留著根網址）`)
  if (redirects === null) problems.push('firebase.json 的 redirects 要是清單')
  else if (redirects.some(r => r.source === '/')) problems.push('firebase.json 的根網址不能轉址，要用改寫')
  if (rc?.projects?.default !== WEBAPP_PROJECT) problems.push(`.firebaserc 的預設專案要是 ${WEBAPP_PROJECT}，現在是 ${rc?.projects?.default ?? '（沒寫）'}`)
  let csp = null
  try { csp = hostingPolicy(hosting) } catch (e) { problems.push(`firebase.json 的標頭讀不出來：${e.message}`) }
  if (csp !== null) problems.push(...policyProblems(csp).map(p => `firebase.json：${p}`))
  return problems
}

export const readJson = (file, label) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { throw new Error(`${label} 讀不出來：${e.message}`) }
}

export const checkProblems = ({ hosting, rc, list, scan }) => [...hostingProblems({ hosting, rc }), ...compareSignoff(list, scan)]

export const readyProblems = ({ list, dist = DIST, sha }) => {
  const problems = unsignedEntries(list).map(p => `簽核沒完成，不部署：${p}`)
  if (!fs.existsSync(path.join(dist, LIST_PAGE))) problems.push(`還沒建網頁版：找不到 ${LIST_PAGE}`)
  if (!SHA_RE.test(String(sha))) problems.push(`這次部署的提交不對：${sha}`)
  else if (!fs.existsSync(path.join(dist, DEPLOYED_FILE)) || fs.readFileSync(path.join(dist, DEPLOYED_FILE), 'utf8') !== sha) problems.push(`輸出裡的 ${DEPLOYED_FILE} 要記這次部署的提交 ${sha.slice(0, 8)}`)
  return problems
}

export const headerOnline = async (fetchFn, url, t, name) => {
  let headers = null
  const r = await getOnline(async (u, o) => { const res = await fetchFn(u, o); headers = res.headers; return res }, url, t, 'text')
  return r.err ? { err: r.err } : { value: headers?.get(name) ?? null }
}

export const onlinePolicyProblems = async ({ fetchFn, bases = WEBAPP_BASES, t, expected }) => {
  const problems = []
  for (const url of bases.flatMap(base => [`${base}/`, `${base}/${LIST_PAGE}`])) {
    const r = await headerOnline(fetchFn, url, t, CSP_KEY)
    if (r.err) { problems.push(r.err); continue }
    if (r.value !== expected) problems.push(`${url} 的安全政策和 firebase.json 寫的不同：「${String(r.value).slice(0, 120)}」`)
    problems.push(...policyProblems(r.value).map(p => `${url}：${p}`))
  }
  return problems
}

export const verifyProblems = async ({ fetchFn, sha, t, expected, bases = WEBAPP_BASES }) => [
  ...await onlinePolicyProblems({ fetchFn, bases, t, expected }),
  ...await sameTextProblems({ fetchFn, bases, path: `/${DEPLOYED_FILE}`, t, expected: sha, label: '這次部署的提交' }),
]

export async function main(argv = process.argv.slice(2), env = process.env, {
  repo = repoRoot, fetchFn = fetch, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)),
  log = s => process.stderr.write(`${s}\n`),
  summary = s => { if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${s}\n`) },
  hosting = undefined, rc = undefined, list = undefined, scan = undefined, dist = DIST,
} = {}) {
  const mode = argv[0]
  const sha = String(env.DEPLOY_SHA ?? '')
  try {
    const conf = () => ({
      hosting: hosting ?? readHosting(),
      rc: rc ?? readJson(RC_FILE, '.firebaserc'),
      list: list ?? readSignoff(),
      scan: scan ?? scanHtmlSinks(repo),
    })
    if (mode === 'check' || mode === 'ready') {
      const c = conf()
      const problems = [...checkProblems(c), ...(mode === 'ready' ? readyProblems({ list: c.list, dist, sha }) : [])]
      if (problems.length) throw new Error(problems.join('；'))
      const msg = `網頁版部署前檢查通過（${mode === 'ready' ? `真部署，${c.list.entries.length} 處都簽完` : `演練，簽核清單 ${c.list.entries.length} 處和畫面一致`}）`
      log(msg)
      summary(msg)
      return 0
    }
    if (mode === 'verify') {
      if (!SHA_RE.test(sha)) throw new Error(`這次部署的提交不對：${sha || '（沒給）'}`)
      const expected = hostingPolicy(hosting ?? readHosting())
      const r = await retryChecks(() => verifyProblems({ fetchFn, sha, t: now(), expected }), { label: '網頁版線上核對', attempts: 10, intervalMs: 6000, sleep, log })
      if (!r.ok) throw new Error(`網頁版線上核對沒過：${r.problems.join('；')}`)
      log(`網頁版線上核對通過（第 ${r.attempts} 次）`)
      summary(`網頁版線上核對通過：${WEBAPP_BASES.join('、')}，提交 ${sha.slice(0, 8)}`)
      return 0
    }
    throw new Error(`不認得的模式：${mode ?? '（沒給）'}，只有 check、ready、verify`)
  } catch (e) {
    log(`網頁版部署（${sha.slice(0, 8) || '沒有提交'}）：${e.message}`)
    summary(`網頁版部署（${sha.slice(0, 8) || '沒有提交'}）出錯：${e.message}`)
    return 1
  }
}

if (isMainScript(import.meta.url)) process.exitCode = await main()
