import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { isMainScript, root } from '../build/lib/root.mjs'
import { REPO, download, githubUrl, sha256 } from './github_release.mjs'
import { headlessNames } from './linux_latest_lib.mjs'
import { verifyAll } from './verify_sig.mjs'

export const DOWNLOAD_BASE = 'https://asn-download.web.app'
export const KEEP_VERSIONS = 3
export const DEFAULT_OUT = path.resolve(root, '..', 'site_download', 'public')
export const DEFAULT_CONF = path.resolve(root, 'src-tauri', 'tauri.conf.json')

const versionOrder = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]
}
const withSigs = names => names.flatMap(name => [name, `${name}.sig`])

export function pickReleases(releases, keep = KEEP_VERSIONS) {
  const published = releases
    .filter(r => !r.draft && !r.prerelease)
    .map(r => ({ version: /^v(\d+\.\d+\.\d+)$/.exec(r.tag_name)?.[1], assets: new Map((r.assets ?? []).map(a => [a.name, a])) }))
    .filter(r => r.version)
    .sort((a, b) => versionOrder(a.version, b.version))
  const picked = []
  for (const release of published) {
    if (picked.length === keep) break
    const wanted = withSigs(headlessNames(release.version))
    const missing = wanted.filter(n => !release.assets.has(n))
    if (missing.length === wanted.length) continue
    if (missing.length) throw new Error(`v${release.version} 的無畫面版檔案不齊，缺：${missing.join('、')}`)
    picked.push(release)
  }
  if (!picked.length) throw new Error('GitHub Release 上找不到任何一版齊全的無畫面版檔案')
  return picked
}

export function manifestOf(picked) {
  const versions = picked.map(r => ({ version: r.version, files: withSigs(headlessNames(r.version)) }))
  return { version: versions[0].version, files: versions[0].files, versions }
}
const manifestText = manifest => `${JSON.stringify(manifest, null, 2)}\n`

export async function isCurrent(manifest, { base = DOWNLOAD_BASE, fetchFn = fetch } = {}) {
  const res = await fetchFn(`${base}/latest.json`, { cache: 'no-store' })
  if (res.status === 404) { await res.body?.cancel?.(); return false }
  if (!res.ok) throw new Error(`讀不到下載站的 latest.json（HTTP ${res.status}）`)
  return (await res.text()) === manifestText(manifest)
}

export async function buildSite(picked, { out = DEFAULT_OUT, pubkeyText, fetchFn = fetch, log = () => {} }) {
  fs.rmSync(out, { recursive: true, force: true })
  for (const { version, assets } of picked) {
    const dir = path.join(out, version)
    fs.mkdirSync(dir, { recursive: true })
    const got = new Map()
    for (const name of withSigs(headlessNames(version))) {
      const bytes = await download(fetchFn, githubUrl(version, name), { log })
      if (bytes.length !== assets.get(name).size) throw new Error(`v${version} 的 ${name} 大小對不上：下載到 ${bytes.length}，Release 記的是 ${assets.get(name).size}`)
      got.set(name, bytes)
    }
    for (const name of headlessNames(version)) {
      const r = verifyAll({ pubkeyText, sigText: got.get(`${name}.sig`).toString('utf8'), fileBytes: got.get(name), expectedFileName: name })
      if (!r.ok) throw new Error(`v${version} 的 ${name} 驗簽沒過：${r.problems.join('；')}`)
      log(`驗簽通過：${name}`)
    }
    for (const [name, bytes] of got) fs.writeFileSync(path.join(dir, name), bytes)
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), [...got].map(([name, bytes]) => `${sha256(bytes)}  ${name}\n`).join(''))
  }
  fs.writeFileSync(path.join(out, 'latest.json'), manifestText(manifestOf(picked)))
}

export async function verifyOnline({ out = DEFAULT_OUT, base = DOWNLOAD_BASE, fetchFn = fetch, log = () => {} } = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'latest.json'), 'utf8'))
  const rels = ['latest.json', ...manifest.versions.flatMap(v => [...v.files, 'SHA256SUMS'].map(f => `${v.version}/${f}`))]
  for (const rel of rels) {
    const want = sha256(fs.readFileSync(path.join(out, ...rel.split('/'))))
    const got = sha256(await download(fetchFn, `${base}/${rel}`, { log }))
    if (got !== want) throw new Error(`線上的 ${rel} 跟這次部署的不一樣`)
    log(`線上一致：${rel} ${got}`)
  }
}

const ghApi = route => JSON.parse(execFileSync('gh', ['api', route], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))
const listReleases = () => ghApi(`repos/${REPO}/releases?per_page=50`)
export const previousRunSucceeded = (api = ghApi) => api(`repos/${REPO}/actions/workflows/download-deploy.yml/runs?branch=main&status=completed&per_page=1`).workflow_runs?.[0]?.conclusion === 'success'

export async function main(argv = process.argv.slice(2), { releases = listReleases, lastRunOk = previousRunSucceeded, out = DEFAULT_OUT, fetchFn = fetch, env = process.env, log = console.log } = {}) {
  const unknown = argv.filter(a => !['--skip-if-current', '--verify-online'].includes(a))
  if (unknown.length) { log(`不認得的參數：${unknown.join(' ')}`); return 2 }
  try {
    if (argv.includes('--verify-online')) { await verifyOnline({ out, fetchFn, log }); return 0 }
    const picked = pickReleases(releases())
    const deploy = !(argv.includes('--skip-if-current') && lastRunOk() && await isCurrent(manifestOf(picked), { fetchFn }))
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `deploy=${deploy}\n`)
    if (!deploy) { log(`下載站已是最新（${picked.map(r => r.version).join('、')}），不部署`); return 0 }
    const pubkeyText = JSON.parse(fs.readFileSync(DEFAULT_CONF, 'utf8')).plugins.updater.pubkey
    await buildSite(picked, { out, pubkeyText, fetchFn, log })
    log(`下載站目錄組好：${picked.map(r => r.version).join('、')}`)
    return 0
  } catch (e) {
    log(`下載站組建失敗：${e.message}`)
    return 1
  }
}
if (isMainScript(import.meta.url)) process.exitCode = await main()
