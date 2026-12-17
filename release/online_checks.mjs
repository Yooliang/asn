import crypto from 'node:crypto'
import { skillVersionInfo } from '../site_official/make-skill-version.mjs'
import { sha256 } from './github_release.mjs'

export { sha256 }
/** 要原樣的位元組（不壓縮）、不讓 CDN 給舊的 */
export const ONLINE_HEADERS = { 'accept-encoding': 'identity', 'cache-control': 'no-cache' }
/** 網址後面加 ?t=（避開 CDN 快取） */
export const withT = (url, t) => `${url}${url.includes('?') ? '&' : '?'}t=${t}`

/** 整批核對重試到全部通過或用完次數：once() 回這一輪沒過的項目；回 { ok, attempts, problems } */
export async function retryChecks(once, { label, attempts, intervalMs, sleep, log }) {
  let problems = []
  for (let n = 1; n <= attempts; n++) {
    problems = await once()
    if (problems.length === 0) return { ok: true, attempts: n, problems }
    log(`${label}第 ${n}／${attempts} 次沒過（${problems.length} 項）：${problems[0]}`)
    if (n < attempts) await sleep(intervalMs)
  }
  return { ok: false, attempts, problems }
}

/** 取一個網址（跟著轉址走）：as＝'text'｜'buffer'；回 { value }，連不上或 HTTP 不是 2xx 回 { err } */
export async function getOnline(fetchFn, url, t, as) {
  let res
  try { res = await fetchFn(withT(url, t), { redirect: 'follow', headers: ONLINE_HEADERS }) } catch (e) { return { err: `連不上 ${url}（${e.message}）` } }
  if (!res.ok) { await res.body?.cancel?.(); return { err: `${url} 回 HTTP ${res.status}` } }
  return as === 'text' ? { value: await res.text() } : { value: Buffer.from(await res.arrayBuffer()) }
}

/** 線上的 .sig 文字（去頭尾空白）要等於預期；label 寫進訊息，例如「.sig」「ASN_0.3.4_amd64.AppImage 的 .sig」。回問題陣列（空＝一致） */
export async function sigProblems({ fetchFn, url, t, expected, label }) {
  const sig = await getOnline(fetchFn, url, t, 'text')
  if (sig.err) return [sig.err]
  return sig.value.trim() === String(expected).trim() ? [] : [`線上 ${label} 與預期不同`]
}

export async function sameTextProblems({ fetchFn, bases, path, t, expected, label }) {
  const problems = []
  for (const base of bases) {
    const r = await getOnline(fetchFn, `${base}${path}`, t, 'text')
    if (r.err) problems.push(r.err)
    else if (r.value !== expected) problems.push(`線上 ${base}${path}（${label}）與 repo 的不同`)
  }
  return problems
}

/**
 * 線上取到的檔，大小與 sha256 要等於預期。actual＝{ sha256, size } 或 { over: true }（下載超過預期大小就停了）；want＝{ sha256, size }。
 * subject 是訊息開頭那一段，原樣接在「大小」與「的 sha256」前面（例如「線上安裝檔」、「線上 ASN_0.3.4_amd64.deb 」）。回問題陣列（空＝一致）
 */
export function digestProblems({ subject, actual, want }) {
  if (actual.over) return [`${subject}大小超過預期的 ${want.size}`]
  const problems = []
  if (actual.size !== want.size) problems.push(`${subject}大小 ${actual.size}，預期 ${want.size}`)
  if (actual.sha256 !== want.sha256) problems.push(`${subject}的 sha256 與預期不同`)
  return problems
}

/** 技能說明檔：線上 skill/version.json 要等於預期，線上說明檔換成 LF 之後的雜湊要等於 version.json 記的。skill＝{ version, sha256 }。回問題陣列 */
export async function skillProblems({ fetchFn, base, t, skill }) {
  const problems = []
  const sv = await getOnline(fetchFn, `${base}/skill/version.json`, t, 'text')
  if (sv.err) problems.push(sv.err)
  else {
    let j = null
    try { j = JSON.parse(sv.value) } catch { problems.push('線上 skill/version.json 不是合法的 JSON') }
    if (j && (j.version !== skill.version || j.sha256 !== skill.sha256)) problems.push('線上 skill/version.json 與預期不同')
  }
  const md = await getOnline(fetchFn, `${base}/skill/asn-cloud-agent.md`, t, 'text')
  if (md.err) problems.push(md.err)
  else {
    let info = null
    try { info = skillVersionInfo(md.value) } catch (x) { problems.push(`線上技能說明檔讀不出版本：${x.message}`) }
    if (info && info.sha256 !== skill.sha256) problems.push('線上技能說明檔的雜湊與 version.json 記的不同')
  }
  return problems
}

/**
 * 串流下載一個網址並邊讀邊算 sha256（不把整個檔讀進記憶體；官網安裝檔動輒幾十 MB）。
 * 回 { sha256, size }；超過 maxBytes 就停止讀取、回 { over: true, size }；連不上、HTTP 不是 2xx、讀到一半斷線、逾時回 { err }。
 * 逾時（timeoutMs）從送出請求算到讀完，fetch 與讀取本文都算在內。
 */
export async function downloadDigest(fetchFn, url, t, { maxBytes = Infinity, timeoutMs = 120000 } = {}) {
  const signal = AbortSignal.timeout(timeoutMs)
  const timedOut = `下載 ${url} 逾時（超過 ${Math.round(timeoutMs / 1000)} 秒）`
  let res
  try { res = await fetchFn(withT(url, t), { redirect: 'follow', headers: ONLINE_HEADERS, signal }) } catch (e) { return { err: signal.aborted ? timedOut : `連不上 ${url}（${e.message}）` } }
  if (!res.ok) { await res.body?.cancel?.(); return { err: `${url} 回 HTTP ${res.status}` } }
  if (!res.body) return { err: `${url} 沒有回傳內容` }
  const hash = crypto.createHash('sha256')
  let size = 0
  try {
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > maxBytes) return { over: true, size }   // return 會收掉串流，不再多讀
      hash.update(chunk)
    }
  } catch (e) { return { err: signal.aborted ? timedOut : `下載 ${url} 中途失敗（${e.message}）` } }
  return { sha256: hash.digest('hex'), size }
}
