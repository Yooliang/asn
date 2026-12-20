import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { isMainScript } from '../build/lib/root.mjs'
import { attachToRelease, releaseState, realGh, realGhUpload, sha256 } from './github_release.mjs'
import { StepError, DesktopPendingError, bad, mergeLinuxLatest, patchLinuxLinks, appImageName, debName, headlessNames, linuxUrl, LINUX_PLATFORM } from './linux_latest_lib.mjs'

export const WAIT_INTERVAL_MS = 60000
export const WAIT_LIMIT = 40
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const KEYS = ['--version', '--signed-dir', '--unsigned-dir', '--index', '--latest', '--out']
const camel = k => k.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())

export function parseArgs(argv) {
  const o = {}
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    if (!KEYS.includes(k)) throw new Error(`不認得的參數：${k}`)
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) throw new Error(`${k} 後面要有值`)
    o[camel(k)] = v
    i++
  }
  for (const k of KEYS) if (!o[camel(k)]) throw new Error(`要給 ${k}`)
  return o
}

/** 資料夾裡的 SHA256SUMS.txt 對每個 names：檔案在、不是空的、雜湊相符；回 Map(檔名 → 內容) */
function checkDir(dir, names) {
  const sumsPath = path.join(dir, 'SHA256SUMS.txt')
  if (!fs.existsSync(sumsPath)) bad(`${dir} 裡沒有 SHA256SUMS.txt`)
  const sums = new Map(fs.readFileSync(sumsPath, 'utf8').split(/\r?\n/).map(l => /^([0-9a-f]{64}) [ *]?(\S.*)$/.exec(l)).filter(Boolean).map(m => [m[2], m[1]]))
  const out = new Map()
  for (const n of names) {
    const p = path.join(dir, n)
    if (!fs.existsSync(p)) bad(`${dir} 裡沒有 ${n}`)
    const buf = fs.readFileSync(p)
    if (!buf.length) bad(`${n} 是空的`)
    if (sums.get(n) !== sha256(buf)) bad(`${n} 的 sha256 與 SHA256SUMS.txt 不符`)
    out.set(n, buf)
  }
  return out
}

export function realGit({ token, cwd = process.cwd(), env = process.env, out = s => console.log(s) } = {}) {
  const b64 = token ? Buffer.from(`x-access-token:${token}`).toString('base64') : ''
  if (b64) out(`::add-mask::${b64}`)
  const scrub = s => { let t = String(s); for (const x of [token, b64]) if (x) t = t.split(x).join('***'); return t }
  return (args, { auth = false } = {}) => {
    const e = { ...env, GIT_TERMINAL_PROMPT: '0' }
    if (auth && b64) Object.assign(e, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${b64}` })
    try { return execFileSync('git', args, { cwd, env: e, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }) }
    catch (err) { throw new Error(scrub(err.stderr || err.message)) }
  }
}

export function refreshFromMain({ latest, index }, git = realGit({ token: process.env.GH_TOKEN })) {
  git(['fetch', 'origin', 'main'], { auth: true })
  git(['checkout', 'FETCH_HEAD', '--', latest, index])
}

async function mergeOnceDesktopPublished(opts, entry, { sleep, refresh, log }) {
  for (let retry = 1; ; retry++) {
    try {
      return mergeLinuxLatest({ latestText: fs.readFileSync(opts.latest, 'utf8'), ...entry })
    } catch (e) {
      if (!(e instanceof DesktopPendingError) || retry > WAIT_LIMIT) throw e
      log(`電腦版還沒寫到官網 latest.json，${WAIT_INTERVAL_MS / 1000} 秒後重讀最新 main（第 ${retry}／${WAIT_LIMIT} 次）`)
      await sleep(WAIT_INTERVAL_MS)
      refresh(opts)
    }
  }
}

export async function run(opts, { gh, ghUpload, fetchFn = fetch, attach = attachToRelease, log = () => {}, sleep = wait, refresh = refreshFromMain } = {}) {
  const { version } = opts
  if (!/^\d+\.\d+\.\d+$/.test(version)) bad(`版本號格式不對：${version}`)
  const app = appImageName(version), deb = debName(version), sigName = `${app}.sig`
  const bridges = headlessNames(version)
  const signed = checkDir(opts.signedDir, [app, ...bridges])
  const unsigned = checkDir(opts.unsignedDir, [app, deb, ...bridges])
  for (const n of [app, ...bridges]) {
    if (!signed.get(n).equals(unsigned.get(n))) bad(`${n} 在 signed 與 unsigned 兩包內容不同`)
    if (!fs.existsSync(path.join(opts.signedDir, `${n}.sig`))) bad(`${opts.signedDir} 裡沒有 ${n}.sig`)
  }
  for (const n of bridges) if (!fs.readFileSync(path.join(opts.signedDir, `${n}.sig`), 'utf8').trim()) bad(`${n}.sig 是空的`)
  const bridgeFiles = bridges.flatMap(n => [n, `${n}.sig`]).map(name => ({ name, file: path.join(opts.signedDir, name) }))
  const sigText = fs.readFileSync(path.join(opts.signedDir, sigName), 'utf8')
  const merged = await mergeOnceDesktopPublished(opts, { version, signature: sigText, url: linuxUrl(version, app) }, { sleep, refresh, log })
  const html = patchLinuxLinks(fs.readFileSync(opts.index, 'utf8').replace(/\r\n/g, '\n'), version)
  let rel
  try { rel = releaseState(gh, version) } catch { bad(`讀不到 Release v${version} 的狀態`) }
  if (!rel) bad(`Release v${version} 不存在：Linux 版只附加到已發的電腦版 Release，請先發電腦版`)
  if (rel.draft) bad(`Release v${version} 還是草稿：請先確認電腦版已公開`)
  for (const n of [deb, app, sigName, ...bridgeFiles.map(b => b.name)]) if (rel.assets.has(n)) bad(`Release v${version} 上已經有 ${n}：不覆蓋，請人工確認`)
  // (c) 產官網檔
  fs.mkdirSync(opts.out, { recursive: true })
  fs.writeFileSync(path.join(opts.out, 'latest.json'), merged.text)
  fs.writeFileSync(path.join(opts.out, 'index.html'), html)
  log(`已產 latest.json 與 index.html（版本 ${version}，加 ${LINUX_PLATFORM}）`)
  // (d) 最後才上傳（同名檔已存在就停、不建 Release、不轉正式；上傳後匿名下載比對雜湊）
  const files = [{ name: deb, file: path.join(opts.unsignedDir, deb) }, { name: app, file: path.join(opts.signedDir, app) }, { name: sigName, file: path.join(opts.signedDir, sigName) }, ...bridgeFiles]
  await attach({ version, files, gh, ghUpload, fetchFn, log })
  return { latest: merged.latest }
}

if (isMainScript(import.meta.url)) {
  try { await run(parseArgs(process.argv.slice(2)), { gh: realGh, ghUpload: (tag, w) => realGhUpload(tag, w.file, { size: w.size, log: m => console.log(m) }), log: m => console.log(m) }) } catch (e) {
    console.error(`Linux 發佈中止：${e.message}${e instanceof StepError ? '' : '（非預期錯誤）'}`)
    process.exit(1)
  }
}
