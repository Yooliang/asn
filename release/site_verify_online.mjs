import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { isMainScript } from '../build/lib/root.mjs'
import { INSTALLER_FILE_RE, REPO, SITE_BASE as DEFAULT_BASE, SITE_UPDATE_OLD, tagOf } from './github_release.mjs'
import { ONLINE_HEADERS, withT, sigProblems, skillProblems, sameTextProblems, digestProblems, downloadDigest, retryChecks } from './online_checks.mjs'
import { BACKEND_CONFIG, SITE_CONFIG_REL } from './site_predeploy.mjs'
export const CONFIG_BASES = [DEFAULT_BASE, new URL(SITE_UPDATE_OLD).origin]
export const UPDATE_HREF_RE = /href="([^"]*\/update\/ASN_\d+\.\d+\.\d+_[^"]+)"/g
const GITHUB_API = 'https://api.github.com'
const SHA256_DIGEST_RE = /^sha256:([0-9a-f]{64})$/i
const API_TIMEOUT_MS = 30000

async function call(fetchFn, url, t, method) {
  try {
    const res = await fetchFn(withT(url, t), { method, redirect: 'follow', headers: ONLINE_HEADERS })
    return { res }
  } catch (e) { return { err: `連不上 ${url}（${e.message}）` } }
}

async function releaseAssets({ fetchFn, version, t, githubToken }) {
  const url = `${GITHUB_API}/repos/${REPO}/releases/tags/${tagOf(version)}`
  let res
  try { res = await fetchFn(withT(url, t), { headers: { ...ONLINE_HEADERS, accept: 'application/vnd.github+json', ...(githubToken ? { authorization: `Bearer ${githubToken}` } : {}) }, signal: AbortSignal.timeout(API_TIMEOUT_MS) }) } catch (e) { return { err: `連不上 ${url}（${e.message}）` } }
  if (!res.ok) {
    await res.body?.cancel?.()
    const limited = res.status === 403 && res.headers?.get?.('x-ratelimit-remaining') === '0'
    return { err: `${url} 回 HTTP ${res.status}${limited ? `（GitHub ${githubToken ? '' : '匿名'}查詢額度用完，稍後再重跑）` : ''}` }
  }
  let j = null
  try { j = JSON.parse(await res.text()) } catch { return { err: `${url} 回的不是合法的 JSON` } }
  if (!Array.isArray(j?.assets)) return { err: `${url} 的回應看不出有哪些檔案` }
  return { assets: new Map(j.assets.map(a => [a.name, { size: a.size, sha256: SHA256_DIGEST_RE.exec(String(a.digest ?? ''))?.[1].toLowerCase() ?? null }])) }
}

/** 安裝檔網址的最後一段（解碼後的檔名）；不是網址回空字串 */
const fileNameOf = url => { try { return decodeURIComponent(new URL(url).pathname.split('/').pop()) } catch { return '' } }

async function installerProblems({ platform, entry, base, fetchFn, t, ctx, downloadTimeoutMs, githubToken }) {
  const name = fileNameOf(entry?.url)
  const m = INSTALLER_FILE_RE.exec(name)
  if (!m) return [`latest.json 的 ${platform} 項網址不是官網的安裝檔：${entry?.url}`]
  const version = m[1]
  const siteFile = `${base}/update/${encodeURIComponent(name)}`
  const sigBad = await sigProblems({ fetchFn, url: `${siteFile}.sig`, t, expected: entry.signature, label: `${name} 的 .sig` })
  if (ctx.passed.has(name)) return sigBad
  let rel = ctx.releases.get(version)
  if (!rel) {
    rel = await releaseAssets({ fetchFn, version, t, githubToken })
    if (rel.err) return [...sigBad, rel.err]
    ctx.releases.set(version, rel)
  }
  const want = rel.assets.get(name)
  if (!want) return [...sigBad, `GitHub 的 ${tagOf(version)} 上沒有 ${name}`]
  if (!want.sha256 || !Number.isInteger(want.size)) return [...sigBad, `GitHub 的 ${tagOf(version)} 沒有記載 ${name} 的大小或雜湊，無法核對`]
  const got = await downloadDigest(fetchFn, siteFile, t, { maxBytes: want.size, timeoutMs: downloadTimeoutMs })
  if (got.err) return [...sigBad, got.err]
  const hashBad = digestProblems({ subject: `線上 ${name} `, actual: got, want })
  if (hashBad.length === 0) ctx.passed.add(name)
  return [...sigBad, ...hashBad]
}

export async function checkOnce({ expectedLatest, expectedSkill, expectedConfig, base, configBases = [base], fetchFn, t, ctx = { passed: new Set(), releases: new Map() }, downloadTimeoutMs = 120000, githubToken = '' }) {
  const problems = []
  const lj = await call(fetchFn, `${base}/update/latest.json`, t, 'GET')
  if (lj.err) problems.push(lj.err)
  else if (!lj.res.ok) problems.push(`${base}/update/latest.json 回 HTTP ${lj.res.status}`)
  else {
    let j = null
    try { j = JSON.parse(await lj.res.text()) } catch { problems.push('線上 latest.json 不是合法的 JSON') }
    if (j && !isDeepStrictEqual(j, expectedLatest)) problems.push(`線上 latest.json 與 repo 的不同（線上 version=${j?.version}，repo version=${expectedLatest?.version}）`)
  }
  const home = await call(fetchFn, `${base}/`, t, 'GET')
  if (home.err) problems.push(home.err)
  else if (!home.res.ok) problems.push(`${base}/ 回 HTTP ${home.res.status}`)
  else {
    const links = [...new Set([...(await home.res.text()).matchAll(UPDATE_HREF_RE)].map(m => m[1]))]
    if (links.length === 0) problems.push('線上首頁找不到安裝檔連結')
    for (const link of links) {
      const r = await call(fetchFn, link, t, 'HEAD')
      if (r.err) problems.push(r.err)
      else {
        await r.res.body?.cancel?.()
        if (r.res.status !== 200) problems.push(`安裝檔連結 ${link} 轉址後回 HTTP ${r.res.status}，預期 200`)
      }
    }
  }
  const entries = Object.entries(expectedLatest?.platforms ?? {})
  if (entries.length === 0) problems.push('repo 的 latest.json 沒有任何平台的安裝檔項，無法核對安裝檔')
  for (const [platform, entry] of entries) problems.push(...await installerProblems({ platform, entry, base, fetchFn, t, ctx, downloadTimeoutMs, githubToken }))
  problems.push(...await skillProblems({ fetchFn, base, t, skill: expectedSkill }))
  problems.push(...await sameTextProblems({ fetchFn, bases: configBases, path: `/${SITE_CONFIG_REL}`, t, expected: expectedConfig, label: '後端網址設定檔，原始檔 shared/backend-config.mjs', hint: '官網可能還沒部署到最新的原始檔，重跑官網部署' }))
  return problems
}

export async function verifySiteOnline({ expectedLatest, expectedSkill, expectedConfig, base = DEFAULT_BASE, configBases = base === DEFAULT_BASE ? CONFIG_BASES : [base], fetchFn = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now, attempts = 10, intervalMs = 15000, downloadTimeoutMs = 120000, log = () => {}, githubToken = '' }) {
  if (!Number.isInteger(expectedSkill?.version) || !/^[0-9a-f]{64}$/.test(String(expectedSkill?.sha256 ?? ''))) throw new Error('缺少預期的技能說明版本與雜湊（site_official/public/skill/version.json）')
  if (typeof expectedConfig !== 'string' || !expectedConfig) throw new Error('缺少預期的後端網址設定檔內容（shared/backend-config.mjs）')
  const ctx = { passed: new Set(), releases: new Map() }
  const r = await retryChecks(() => checkOnce({ expectedLatest, expectedSkill, expectedConfig, configBases, base, fetchFn, t: now(), ctx, downloadTimeoutMs, githubToken }), { label: '官網線上核對', attempts, intervalMs, sleep, log })
  return { ...r, installers: [...ctx.passed] }
}

export async function main(argv = process.argv.slice(2), { readFile = p => fs.readFileSync(p, 'utf8'), log = console.log, fetchFn = fetch, sleep, env = process.env } = {}) {
  const arg = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined }
  const site = arg('--site') ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'site_official')
  try {
    const expectedLatest = JSON.parse(readFile(path.join(site, 'public', 'update', 'latest.json')))
    const expectedSkill = JSON.parse(readFile(path.join(site, 'public', 'skill', 'version.json')))
    const expectedConfig = readFile(BACKEND_CONFIG)
    const r = await verifySiteOnline({
      expectedLatest, expectedSkill, expectedConfig, base: arg('--base') ?? DEFAULT_BASE, fetchFn, sleep, log, githubToken: env.GITHUB_TOKEN ?? '',
      ...(arg('--attempts') ? { attempts: Number(arg('--attempts')) } : {}),
      ...(arg('--interval') ? { intervalMs: Number(arg('--interval')) } : {}),
    })
    if (!r.ok) { log(`官網線上核對沒過（${r.attempts} 次後）：`); for (const p of r.problems) log(`- ${p}`); return 1 }
    log(`官網線上核對通過（第 ${r.attempts} 次）：v${expectedLatest.version}，已核對 ${r.installers.length} 個安裝檔的雜湊與 .sig、技能說明檔、後端網址設定檔`)
    return 0
  } catch (e) { log(`官網線上核對中止：${e.message}`); return 1 }
}
if (isMainScript(import.meta.url)) process.exit(await main())
