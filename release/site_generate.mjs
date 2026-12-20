import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { isMainScript } from '../build/lib/root.mjs'
import { REPO, download, githubUrl, installerFiles } from './github_release.mjs'
import { buildLatestJson, installerUrl, patchDownloadLink, resolveNotes, INSTALLER_HREF_RE } from './release-lib.mjs'
import { sigMatchesLatest } from './verify_sig.mjs'
import { SiteFilesError, SITE_BASE, compareVersions, fetchOnlineLatest, versionNotBackProblem } from './site_files.mjs'
import { mergeLinuxLatest, patchLinuxLinks, linuxUrl, appImageName, debName, LINUX_PLATFORM } from './linux_latest_lib.mjs'

const bad = msg => { throw new SiteFilesError(msg) }
const TAG_RE = /^v(\d+\.\d+\.\d+)$/
const lf = text => String(text).replace(/\r\n/g, '\n')
const cut = v => {
  if (v === undefined) return '（沒有）'
  const s = String(v)
  return s.length > 80 ? `${s.slice(0, 80)}…` : s
}

const newest = (releases, namesOf) => {
  let best = null
  for (const r of releases ?? []) {
    if (!r || r.draft || r.prerelease) continue
    const version = TAG_RE.exec(r.tag_name ?? '')?.[1]
    if (!version) continue
    const have = new Set((r.assets ?? []).map(a => a.name))
    if (!namesOf(version).every(n => have.has(n))) continue
    if (!best || compareVersions(version, best.version) > 0) best = { version, publishedAt: r.published_at }
  }
  return best
}

export const pickDesktop = releases => {
  const found = newest(releases, installerFiles)
  if (!found) bad('GitHub Release 上找不到任何一版齊全的電腦版安裝檔與簽章')
  return found
}

export const pickLinux = releases => {
  const found = newest(releases, v => [appImageName(v), `${appImageName(v)}.sig`, debName(v)])
  return found ? { version: found.version } : null
}

export async function generateSite({ releases, readSig, changelogFor, indexHtml }) {
  const { version, publishedAt } = pickDesktop(releases)
  const linux = pickLinux(releases)
  const [, sigName] = installerFiles(version)
  const sigText = await readSig(version, sigName)
  const { notes } = resolveNotes({ arg: '', changelog: await changelogFor(version), version })
  const latest = buildLatestJson({ version, notes, pubDate: publishedAt, signature: sigText })
  const m = sigMatchesLatest({ sigText, latest })
  if (!m.ok) bad(m.problems.join('；'))
  let latestText = `${JSON.stringify(latest, null, 2)}\n`
  if (linux?.version === version) {
    const signature = await readSig(version, `${appImageName(version)}.sig`)
    latestText = mergeLinuxLatest({ latestText, version, signature, url: linuxUrl(version, appImageName(version)) }).text
  }
  let html = lf(indexHtml)
  if (!html.match(INSTALLER_HREF_RE)) bad('index.html 裡找不到安裝檔連結，不知道要改哪裡')
  html = patchDownloadLink(html, installerUrl(version))
  if (linux) html = patchLinuxLinks(html, linux.version)
  return { version, linuxVersion: linux?.version ?? null, latestText, indexText: html }
}

const firstLineDiff = (a, b) => {
  const x = a.split('\n'), y = b.split('\n')
  const n = Math.max(x.length, y.length)
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return `第 ${i + 1} 行 產生器：${cut(x[i])}；現有：${cut(y[i])}`
  return ''
}

export function diffFiles({ latestText, indexText }, { currentLatest, currentIndex }) {
  const out = []
  let want, have
  try { want = JSON.parse(latestText) } catch { return ['產生器的 latest.json 不是合法的 JSON'] }
  try { have = JSON.parse(currentLatest) } catch { out.push('現有的 latest.json 不是合法的 JSON') }
  if (have) {
    if (want.version !== have.version) out.push(`latest.json 的 version：產生器 ${cut(want.version)}；現有 ${cut(have.version)}`)
    if (want.notes !== have.notes) out.push(`latest.json 的 notes：產生器 ${cut(want.notes)}；現有 ${cut(have.notes)}`)
    const names = new Set([...Object.keys(want.platforms ?? {}), ...Object.keys(have.platforms ?? {})])
    for (const p of names) {
      const a = want.platforms?.[p], b = have.platforms?.[p]
      if (!a || !b) { out.push(`latest.json 的 platforms.${p}：產生器${a ? '有' : '沒有'}；現有${b ? '有' : '沒有'}`); continue }
      for (const k of ['signature', 'url']) if (a[k] !== b[k]) out.push(`latest.json 的 platforms.${p}.${k}：產生器 ${cut(a[k])}；現有 ${cut(b[k])}`)
    }
  }
  const idxA = lf(indexText), idxB = lf(currentIndex)
  if (idxA !== idxB) out.push(`index.html 不同：${firstLineDiff(idxA, idxB)}`)
  return out
}

export function parseArgs(argv) {
  let site = null, check = false, write = false
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    if (k === '--check') check = true
    else if (k === '--write') write = true
    else if (k === '--site') {
      const v = argv[i + 1]
      if (v === undefined || v.startsWith('--')) throw new Error('--site 後面要有值')
      site = v
      i++
    } else throw new Error(`不認得的參數：${k}`)
  }
  if (!site) throw new Error('要給 --site')
  if (check === write) throw new Error('--check 與 --write 要擇一')
  return { site, mode: check ? 'check' : 'write' }
}

export async function run({ site, mode }, { listReleases, readSig, changelogFor, fetchFn = fetch, now = () => Date.now(), readFile = p => fs.readFileSync(p, 'utf8'), writeFile = (p, t) => fs.writeFileSync(p, t), exists = p => fs.existsSync(p), log = () => {} }) {
  const latestPath = path.join(site, 'public', 'update', 'latest.json')
  const indexPath = path.join(site, 'public', 'index.html')
  if (mode === 'write' && !exists(path.dirname(latestPath))) throw new Error(`官網資料夾不存在：${path.dirname(latestPath)}`)
  const built = await generateSite({ releases: await listReleases(), readSig, changelogFor, indexHtml: readFile(indexPath) })
  const online = await fetchOnlineLatest({ fetchFn, now, base: SITE_BASE })
  const problem = versionNotBackProblem({ version: built.version, online: online.version, allowSame: true })
  if (mode === 'write') {
    if (problem) throw new SiteFilesError(problem)
    writeFile(latestPath, built.latestText)
    writeFile(indexPath, built.indexText)
    log(`已寫入 latest.json 與 index.html（電腦版 ${built.version}，Linux ${built.linuxVersion ?? '無'}）`)
    return 0
  }
  const problems = diffFiles(built, { currentLatest: readFile(latestPath), currentIndex: readFile(indexPath) })
  if (problem) problems.push(problem)
  if (problems.length) {
    for (const p of problems) log(`差異：${p}`)
    return 1
  }
  log('產生器與現有檔等價')
  return 0
}

const gh = args => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

export const realDeps = () => ({
  listReleases: async () => JSON.parse(gh(['api', `repos/${REPO}/releases?per_page=100`])),
  readSig: async (version, name) => (await download(fetch, githubUrl(version, name))).toString('utf8'),
  changelogFor: async version => gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${REPO}/contents/app/CHANGELOG.md?ref=v${version}`]),
  log: m => console.log(m),
})

if (isMainScript(import.meta.url)) {
  let opts
  try { opts = parseArgs(process.argv.slice(2)) } catch (e) { console.error(`參數錯誤：${e.message}`); process.exit(2) }
  try { process.exit(await run(opts, realDeps())) } catch (e) { console.error(`產生官網檔中止：${e.message}`); process.exit(1) }
}
