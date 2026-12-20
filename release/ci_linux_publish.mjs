import fs from 'node:fs'
import path from 'node:path'
import { isMainScript } from '../build/lib/root.mjs'
import { attachToRelease, releaseState, realGh, realGhUpload, sha256 } from './github_release.mjs'
import { StepError, bad, appImageName, debName, headlessNames } from './linux_latest_lib.mjs'

export const WAIT_INTERVAL_MS = 60000
export const WAIT_LIMIT = 40
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const KEYS = ['--version', '--signed-dir', '--unsigned-dir']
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

async function waitDesktopPublished(gh, version, { sleep, log }) {
  for (let retry = 1; ; retry++) {
    let rel
    try { rel = releaseState(gh, version) } catch { bad(`讀不到 Release v${version} 的狀態`) }
    if (rel && !rel.draft) return rel
    if (retry > WAIT_LIMIT) {
      if (!rel) bad(`Release v${version} 不存在：Linux 版只附加到已發的電腦版 Release，請先發電腦版`)
      bad(`Release v${version} 還是草稿：請先確認電腦版已公開`)
    }
    log(`電腦版還沒發出（Release v${version} 不存在或還是草稿），${WAIT_INTERVAL_MS / 1000} 秒後再查（第 ${retry}／${WAIT_LIMIT} 次）`)
    await sleep(WAIT_INTERVAL_MS)
  }
}

export async function run(opts, { gh, ghUpload, fetchFn = fetch, attach = attachToRelease, log = () => {}, sleep = wait } = {}) {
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
  if (!fs.readFileSync(path.join(opts.signedDir, sigName), 'utf8').trim()) bad(`${app} 的簽章是空的`)
  const bridgeFiles = bridges.flatMap(n => [n, `${n}.sig`]).map(name => ({ name, file: path.join(opts.signedDir, name) }))
  const rel = await waitDesktopPublished(gh, version, { sleep, log })
  for (const n of [deb, app, sigName, ...bridgeFiles.map(b => b.name)]) if (rel.assets.has(n)) bad(`Release v${version} 上已經有 ${n}：不覆蓋，請人工確認`)
  const files = [{ name: deb, file: path.join(opts.unsignedDir, deb) }, { name: app, file: path.join(opts.signedDir, app) }, { name: sigName, file: path.join(opts.signedDir, sigName) }, ...bridgeFiles]
  await attach({ version, files, gh, ghUpload, fetchFn, log })
}

if (isMainScript(import.meta.url)) {
  try { await run(parseArgs(process.argv.slice(2)), { gh: realGh, ghUpload: (tag, w) => realGhUpload(tag, w.file, { size: w.size, log: m => console.log(m) }), log: m => console.log(m) }) } catch (e) {
    console.error(`Linux 發佈中止：${e.message}${e instanceof StepError ? '' : '（非預期錯誤）'}`)
    process.exit(1)
  }
}
