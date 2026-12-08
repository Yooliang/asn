// CI 發版：Linux 版附加到既有 Release、產官網要用的 latest.json 與 index.html（#2022 ③④）。只寫到 --out 資料夾，不推 main、不部署官網。
// 前提：同一版的電腦版已發好（Release 已公開、main 上的 latest.json 已是這一版且有 windows 項）。沒發好就「在任何上傳之前」停下來，沒有副作用；
// 發好電腦版之後，在這次 run 按 Re-run failed jobs（checkout 取最新 main）。
// 用法：node release/ci_linux_publish.mjs --version <版本> --signed-dir <asn-linux-signed> --unsigned-dir <asn-linux-unsigned> --index <site/public/index.html> --latest <site/public/update/latest.json> --out <資料夾>
// 與本機版（linux_publish.mjs）共用 linux_latest_lib.mjs 的合併邏輯與 github_release.mjs 的 attachToRelease。不讀任何金鑰；GH_TOKEN 由環境帶入。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { attachToRelease, releaseState } from './github_release.mjs'
import { StepError, bad, mergeLinuxLatest, patchLinuxLinks, appImageName, debName, bridgeNames, linuxUrl, LINUX_PLATFORM } from './linux_latest_lib.mjs'

const KEYS = ['--version', '--signed-dir', '--unsigned-dir', '--index', '--latest', '--out']
const camel = k => k.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex')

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

/** 前提不成立就丟 StepError、不上傳任何東西。gh、attach 可注入（測試用假的） */
export async function run(opts, { gh, fetchFn = fetch, attach = attachToRelease, log = () => {} } = {}) {
  const { version } = opts
  if (!/^\d+\.\d+\.\d+$/.test(version)) bad(`版本號格式不對：${version}`)
  const app = appImageName(version), deb = debName(version), sigName = `${app}.sig`
  // (a) 兩包各自核對 SHA256SUMS；簽章前後的 AppImage 要是同一個檔（簽章只多一個 .sig）
  const bridges = bridgeNames(version)
  const signed = checkDir(opts.signedDir, [app, ...bridges])
  const unsigned = checkDir(opts.unsignedDir, [app, deb, ...bridges])
  for (const n of [app, ...bridges]) {
    if (!signed.get(n).equals(unsigned.get(n))) bad(`${n} 在 signed 與 unsigned 兩包內容不同`)
    if (!fs.existsSync(path.join(opts.signedDir, `${n}.sig`))) bad(`${opts.signedDir} 裡沒有 ${n}.sig`)
  }
  for (const n of bridges) if (!fs.readFileSync(path.join(opts.signedDir, `${n}.sig`), 'utf8').trim()) bad(`${n}.sig 是空的`)
  const bridgeFiles = bridges.flatMap(n => [n, `${n}.sig`]).map(name => ({ name, file: path.join(opts.signedDir, name) }))
  const sigText = fs.readFileSync(path.join(opts.signedDir, sigName), 'utf8')
  // (b) 純前提檢查：到這裡為止沒有任何副作用
  const merged = mergeLinuxLatest({ latestText: fs.readFileSync(opts.latest, 'utf8'), version, signature: sigText, url: linuxUrl(version, app) })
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
  await attach({ version, files, gh, fetchFn, log })
  return { latest: merged.latest }
}

const realGh = args => { try { return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { throw new Error(String(e.stderr || e.message)) } }

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await run(parseArgs(process.argv.slice(2)), { gh: realGh, log: m => console.log(m) }) } catch (e) {
    console.error(`Linux 發佈中止：${e.message}${e instanceof StepError ? '' : '（非預期錯誤）'}`)
    process.exit(1)
  }
}
