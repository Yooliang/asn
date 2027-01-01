import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainScript } from '../build/lib/root.mjs'
import { retryChecks, sameTextProblems } from '../release/online_checks.mjs'
import { RELAY_URL } from '../shared/backend-config.mjs'
import { DEPLOYED_FILE } from '../ci/demo_deploy.mjs'
import { CSP_KEY, headerOnline, parsePolicy, policyProblems as webPolicyProblems, readJson } from '../site_webapp/deploy.mjs'
import { DIST, LIFF_CONFIG_FILE, LIFF_ID_RE, LIFF_PAGE } from './build.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

export const LIFF_SITE = 'asn-liff'
export const LIFF_PROJECT = 'asnmessenger'
export const LIFF_BASES = Object.freeze(['https://asn-liff.web.app', 'https://line.myasn.app'])
export const LIFF_PROBE_PATHS = Object.freeze(['/', '/i/check'])
export const LIFF_SDK_HOSTS = Object.freeze(['https://api.line.me', 'https://liffsdk.line-scdn.net'])
export const HOSTING_FILE = path.join(here, 'firebase.json')
export const RC_FILE = path.join(here, '.firebaserc')
const SHA_RE = /^[0-9a-f]{40}$/

export const readHosting = (file = HOSTING_FILE) => readJson(file, 'firebase.json').hosting

export const hostingPolicy = hosting => (Array.isArray(hosting?.headers) ? hosting.headers : []).filter(h => h?.source === '**').flatMap(h => h.headers ?? []).find(h => h.key === CSP_KEY)?.value

export const policyProblems = (value, relay = RELAY_URL) => {
  const problems = webPolicyProblems(value, relay, { connectExtra: LIFF_SDK_HOSTS })
  if (typeof value !== 'string' || !value.trim()) return problems
  if ((parsePolicy(value).directives.get('frame-ancestors') ?? []).join(' ') !== "'none'") problems.push("frame-ancestors 要是 'none'")
  return problems
}

export const hostingProblems = ({ hosting, rc, dist = DIST, siteDir = here }) => {
  const problems = []
  if (!hosting || typeof hosting !== 'object') return ['firebase.json 沒有 hosting']
  if (hosting.site !== LIFF_SITE) problems.push(`firebase.json 的站台要是 ${LIFF_SITE}，現在是 ${hosting.site ?? '（沒寫）'}`)
  if (typeof hosting.public !== 'string' || path.resolve(siteDir, hosting.public) !== path.resolve(dist)) problems.push(`firebase.json 的 public 要指到建置的輸出資料夾 ${path.basename(dist)}，現在是 ${hosting.public ?? '（沒寫）'}`)
  const rewrites = Array.isArray(hosting.rewrites) ? hosting.rewrites : []
  if (rewrites.length !== 1 || rewrites[0]?.source !== '**' || rewrites[0]?.destination !== `/${LIFF_PAGE}`) problems.push(`firebase.json 只能有一條改寫：所有路徑都到 /${LIFF_PAGE}`)
  if (hosting.redirects !== undefined) problems.push('firebase.json 不能有轉址，LIFF 連結後面的路徑要原樣留著')
  if (rc?.projects?.default !== LIFF_PROJECT) problems.push(`.firebaserc 的預設專案要是 ${LIFF_PROJECT}，現在是 ${rc?.projects?.default ?? '（沒寫）'}`)
  problems.push(...policyProblems(hostingPolicy(hosting)).map(p => `firebase.json：${p}`))
  return problems
}

export const liffIdOf = source => /^export const LIFF_ID = ("[^"\n]*")\n?$/.exec(String(source ?? ''))?.[1]?.slice(1, -1) ?? ''

export const readyProblems = ({ dist = DIST, sha }) => {
  const problems = []
  if (!fs.existsSync(path.join(dist, LIFF_PAGE))) problems.push(`還沒建 LINE 入口：找不到 ${LIFF_PAGE}`)
  const config = path.join(dist, 'vendor', LIFF_CONFIG_FILE)
  const id = fs.existsSync(config) ? liffIdOf(fs.readFileSync(config, 'utf8')) : ''
  if (!LIFF_ID_RE.test(id)) problems.push('建的時候沒帶 LIFF ID（repo 變數 ASN_LIFF_ID 沒設或格式不對），部署上去只會顯示無法使用頁')
  if (!SHA_RE.test(String(sha))) problems.push(`這次部署的提交不對：${sha}`)
  else if (!fs.existsSync(path.join(dist, DEPLOYED_FILE)) || fs.readFileSync(path.join(dist, DEPLOYED_FILE), 'utf8') !== sha) problems.push(`輸出裡的 ${DEPLOYED_FILE} 要記這次部署的提交 ${sha.slice(0, 8)}`)
  return problems
}

export const onlinePolicyProblems = async ({ fetchFn, bases = LIFF_BASES, t, expected }) => {
  const problems = []
  for (const url of bases.flatMap(base => LIFF_PROBE_PATHS.map(p => `${base}${p}`))) {
    const r = await headerOnline(fetchFn, url, t, CSP_KEY)
    if (r.err) { problems.push(r.err); continue }
    if (r.value !== expected) problems.push(`${url} 的安全政策和 firebase.json 寫的不同：「${String(r.value).slice(0, 120)}」`)
    problems.push(...policyProblems(r.value).map(p => `${url}：${p}`))
  }
  return problems
}

export const verifyProblems = async ({ fetchFn, sha, t, expected, bases = LIFF_BASES }) => [
  ...await onlinePolicyProblems({ fetchFn, bases, t, expected }),
  ...await sameTextProblems({ fetchFn, bases, path: `/${DEPLOYED_FILE}`, t, expected: sha, label: '這次部署的提交' }),
]

export async function main(argv = process.argv.slice(2), env = process.env, {
  fetchFn = fetch, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)),
  log = s => process.stderr.write(`${s}\n`),
  summary = s => { if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${s}\n`) },
  hosting = undefined, rc = undefined, dist = DIST,
} = {}) {
  const mode = argv[0]
  const sha = String(env.DEPLOY_SHA ?? '')
  try {
    if (mode === 'check' || mode === 'ready') {
      const problems = [...hostingProblems({ hosting: hosting ?? readHosting(), rc: rc ?? readJson(RC_FILE, '.firebaserc') }), ...(mode === 'ready' ? readyProblems({ dist, sha }) : [])]
      if (problems.length) throw new Error(problems.join('；'))
      const msg = `LINE 入口部署前檢查通過（${mode === 'ready' ? '真部署' : '演練'}）`
      log(msg)
      summary(msg)
      return 0
    }
    if (mode === 'verify') {
      if (!SHA_RE.test(sha)) throw new Error(`這次部署的提交不對：${sha || '（沒給）'}`)
      const expected = hostingPolicy(hosting ?? readHosting())
      const r = await retryChecks(() => verifyProblems({ fetchFn, sha, t: now(), expected }), { label: 'LINE 入口線上核對', attempts: 10, intervalMs: 6000, sleep, log })
      if (!r.ok) throw new Error(`LINE 入口線上核對沒過：${r.problems.join('；')}`)
      log(`LINE 入口線上核對通過（第 ${r.attempts} 次）`)
      summary(`LINE 入口線上核對通過：${LIFF_BASES.join('、')}，提交 ${sha.slice(0, 8)}`)
      return 0
    }
    throw new Error(`不認得的模式：${mode ?? '（沒給）'}，只有 check、ready、verify`)
  } catch (e) {
    log(`LINE 入口部署（${sha.slice(0, 8) || '沒有提交'}）：${e.message}`)
    summary(`LINE 入口部署（${sha.slice(0, 8) || '沒有提交'}）出錯：${e.message}`)
    return 1
  }
}

if (isMainScript(import.meta.url)) process.exitCode = await main()
