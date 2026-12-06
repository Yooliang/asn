// 官網部署後的線上核對（#1947 ④、1947-3）：部署完從網路上再看一遍，確認這一版真的上線。
// 核對：1. 線上 update/latest.json 的 JSON 內容等於 repo 的 site/public/update/latest.json
//       2. 首頁裡所有指向 /update/ASN_*（安裝檔）的連結，跟著轉址之後回 200
//       3. latest.json 每個平台的安裝檔：線上（官網路徑轉到 GitHub Release）下載回來的 sha256 與大小，等於 GitHub 這一版 Release 記載的；
//          線上 .sig 等於 repo latest.json 的 signature
//       4. 線上 skill/version.json 等於 repo 的 site/public/skill/version.json，線上技能說明檔換成 LF 的雜湊等於它記的
// 安裝檔的預期雜湊從哪來：CI 上沒有安裝檔，官網也不放安裝檔（只轉址到 GitHub Release）；repo 裡沒有記安裝檔雜湊，
//   所以取 GitHub 這一版 Release 的檔案清單（匿名讀公開 API，不需要金鑰）：每個檔有 GitHub 上傳時算的大小與 sha256。
//   這一項核對的是「官網路徑轉過去拿到的檔，跟 Release 上的是同一個」（CDN、轉址、半截下載都會被抓到）；
//   安裝檔是否就是建置出來的那個，由發版流程的簽章前後雜湊與驗簽負責，不在這裡。
// 一律帶 ?t= 與 cache-control: no-cache；CDN 慢，整批重試 attempts 次（已核對過的安裝檔不重抓）。fetch／sleep 皆可注入，測試不真的等。
// 取檔、.sig、雜湊、技能說明檔的判斷都在 online_checks.mjs（本機發版後的 verify_online.mjs 共用同一份）。訊息只寫哪一項不符，不貼內容。
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { INSTALLER_FILE_RE, REPO, tagOf } from './github_release.mjs'
import { ONLINE_HEADERS, withT, sigProblems, skillProblems, digestProblems, downloadDigest } from './online_checks.mjs'

export const DEFAULT_BASE = 'https://asnmessenger.web.app'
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

/** GitHub 這一版 Release 上各檔的大小與雜湊（匿名讀公開 API）；回 { assets: Map(檔名 → { size, sha256 }) }，讀不到回 { err }。沒有雜湊記載的檔 sha256 是 null */
async function releaseAssets({ fetchFn, version, t }) {
  const url = `${GITHUB_API}/repos/${REPO}/releases/tags/${tagOf(version)}`
  let res
  try { res = await fetchFn(withT(url, t), { headers: { ...ONLINE_HEADERS, accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(API_TIMEOUT_MS) }) } catch (e) { return { err: `連不上 ${url}（${e.message}）` } }
  if (!res.ok) {
    await res.body?.cancel?.()
    const limited = res.status === 403 && res.headers?.get?.('x-ratelimit-remaining') === '0'
    return { err: `${url} 回 HTTP ${res.status}${limited ? '（GitHub 匿名查詢額度用完，稍後再重跑）' : ''}` }
  }
  let j = null
  try { j = JSON.parse(await res.text()) } catch { return { err: `${url} 回的不是合法的 JSON` } }
  if (!Array.isArray(j?.assets)) return { err: `${url} 的回應看不出有哪些檔案` }
  return { assets: new Map(j.assets.map(a => [a.name, { size: a.size, sha256: SHA256_DIGEST_RE.exec(String(a.digest ?? ''))?.[1].toLowerCase() ?? null }])) }
}

/** 安裝檔網址的最後一段（解碼後的檔名）；不是網址回空字串 */
const fileNameOf = url => { try { return decodeURIComponent(new URL(url).pathname.split('/').pop()) } catch { return '' } }

/** latest.json 一個平台項的線上核對：.sig 等於 repo 的簽章；安裝檔雜湊等於 GitHub Release 記載的。回問題陣列 */
async function installerProblems({ platform, entry, base, fetchFn, t, ctx, downloadTimeoutMs }) {
  const name = fileNameOf(entry?.url)
  const m = INSTALLER_FILE_RE.exec(name)
  if (!m) return [`latest.json 的 ${platform} 項網址不是官網的安裝檔：${entry?.url}`]
  const version = m[1]
  const siteFile = `${base}/update/${encodeURIComponent(name)}`
  const sigBad = await sigProblems({ fetchFn, url: `${siteFile}.sig`, t, expected: entry.signature, label: `${name} 的 .sig` })
  if (ctx.passed.has(name)) return sigBad
  let rel = ctx.releases.get(version)
  if (!rel) {
    rel = await releaseAssets({ fetchFn, version, t })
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

/** 一輪核對，回問題陣列（空＝通過）。ctx＝同一次核對各輪共用的記憶（已核對過的安裝檔、已讀過的 Release 清單） */
export async function checkOnce({ expectedLatest, expectedSkill, base, fetchFn, t, ctx = { passed: new Set(), releases: new Map() }, downloadTimeoutMs = 120000 }) {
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
  for (const [platform, entry] of entries) problems.push(...await installerProblems({ platform, entry, base, fetchFn, t, ctx, downloadTimeoutMs }))
  problems.push(...await skillProblems({ fetchFn, base, t, skill: expectedSkill }))
  return problems
}

/** 回 { ok, attempts, problems, installers（核對過雜湊的安裝檔檔名） }。expectedSkill＝repo 的 skill/version.json（{ version, sha256 }），一定要給 */
export async function verifySiteOnline({ expectedLatest, expectedSkill, base = DEFAULT_BASE, fetchFn = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now, attempts = 10, intervalMs = 15000, downloadTimeoutMs = 120000, log = () => {} }) {
  if (!Number.isInteger(expectedSkill?.version) || !/^[0-9a-f]{64}$/.test(String(expectedSkill?.sha256 ?? ''))) throw new Error('缺少預期的技能說明版本與雜湊（site/public/skill/version.json）')
  const ctx = { passed: new Set(), releases: new Map() }
  let problems = []
  for (let n = 1; n <= attempts; n++) {
    problems = await checkOnce({ expectedLatest, expectedSkill, base, fetchFn, t: now(), ctx, downloadTimeoutMs })
    if (problems.length === 0) return { ok: true, attempts: n, problems, installers: [...ctx.passed] }
    log(`官網線上核對第 ${n}／${attempts} 次沒過（${problems.length} 項）：${problems[0]}`)
    if (n < attempts) await sleep(intervalMs)
  }
  return { ok: false, attempts, problems, installers: [...ctx.passed] }
}

// 薄 CLI：node release/site_verify_online.mjs [--site site] [--base 網址] [--attempts N] [--interval 毫秒]
export async function main(argv = process.argv.slice(2), { readFile = p => fs.readFileSync(p, 'utf8'), log = console.log, fetchFn = fetch, sleep } = {}) {
  const arg = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined }
  const site = arg('--site') ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'site')
  try {
    const expectedLatest = JSON.parse(readFile(path.join(site, 'public', 'update', 'latest.json')))
    const expectedSkill = JSON.parse(readFile(path.join(site, 'public', 'skill', 'version.json')))
    const r = await verifySiteOnline({
      expectedLatest, expectedSkill, base: arg('--base') ?? DEFAULT_BASE, fetchFn, sleep, log,
      ...(arg('--attempts') ? { attempts: Number(arg('--attempts')) } : {}),
      ...(arg('--interval') ? { intervalMs: Number(arg('--interval')) } : {}),
    })
    if (!r.ok) { log(`官網線上核對沒過（${r.attempts} 次後）：`); for (const p of r.problems) log(`- ${p}`); return 1 }
    log(`官網線上核對通過（第 ${r.attempts} 次）：v${expectedLatest.version}，已核對 ${r.installers.length} 個安裝檔的雜湊與 .sig、技能說明檔`)
    return 0
  } catch (e) { log(`官網線上核對中止：${e.message}`); return 1 }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main())
