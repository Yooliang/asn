// 在 Windows／macOS／Linux 本機交叉編譯 Linux 靜態的 asn-bridge（無視窗橋）與 asn-cli（一起發、一起更新，#2863）：x86_64（預設）與 aarch64。發版流程（asn-release-linux.yml）也走這一支。
// 做法：<架構>-unknown-linux-musl 目標＋cargo-zigbuild（zig 當連結器，ring 的 C 程式也能編）。
// 用法：npm run build:linux-bridge [-- --target <三元組>] [-- --skip-build] [-- --target-dir <路徑>]
// ELF 的機器型別跟著 --target 的架構檢查；不認得的架構直接失敗。
// 產物：<src-tauri>/target/linux/asn-bridge、asn-cli（x86_64）或 asn-bridge-<架構>、asn-cli-<架構>（在 .gitignore 內，不進 git）。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { isMainScript, root } from './lib/root.mjs'
import { sha256 } from '../release/github_release.mjs'

export { sha256 }
export const ROOT = root
export const DEFAULT_TARGET = 'x86_64-unknown-linux-musl'
export const BINS = ['asn-bridge', 'asn-cli']
const FORBIDDEN = [['webkit', /libwebkit|webkit2gtk|webkit_/], ['gtk', /libgtk|gtk-[234]/], ['libsoup', /libsoup/], ['libssl', /libssl\.so|openssl \d+\.\d+\.\d+/]]
const FORBIDDEN_CASED = [['gtk', /gtk_[a-z0-9]+_[a-z0-9_]+|(?<![A-Za-z0-9_])gtk_(?:init|main)(?![A-Za-z0-9_])/]]
const PRINTABLE_RUN = /[\x20-\x7e]{4,}/g
/** 架構 → ELF e_machine 與給人看的名字 */
export const MACHINES = { x86_64: { code: 62, name: 'x86-64' }, aarch64: { code: 183, name: 'aarch64' } }

/** 目標三元組的架構（第一段）；不認得就丟錯，不猜。 */
export function archOf(target) {
  const arch = String(target).split('-')[0]
  if (!Object.hasOwn(MACHINES, arch)) throw new Error(`不認得的架構：${target}（只收 ${Object.keys(MACHINES).join('、')}）`)
  return arch
}

/** 解析命令列參數。 */
export function parseArgs(argv) {
  const o = { target: DEFAULT_TARGET, skipBuild: false, targetDir: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--skip-build') o.skipBuild = true
    else if (a === '--target' || a === '--target-dir') {
      const v = argv[++i]
      if (!v) throw new Error(`${a} 需要一個值`)
      if (a === '--target') o.target = v
      else o.targetDir = v
    } else throw new Error(`不認得的參數：${a}`)
  }
  return o
}

/** 路徑組法：cargo 目標資料夾、編出來的檔、最後放的檔。 */
export function resolvePaths({ target = DEFAULT_TARGET, targetDir = null, env = process.env, root = ROOT } = {}) {
  const manifest = path.join(root, 'src-tauri', 'Cargo.toml')
  const cargoTarget = path.resolve(targetDir || env.CARGO_TARGET_DIR || path.join(root, 'src-tauri', 'target'))
  const outDir = path.join(root, 'src-tauri', 'target', 'linux')
  const arch = archOf(target)
  const files = BINS.map(bin => ({ bin, built: path.join(cargoTarget, target, 'release', bin), out: path.join(outDir, arch === 'x86_64' ? bin : `${bin}-${arch}`) }))
  return { manifest, cargoTarget, outDir, files, built: files[0].built, out: files[0].out }
}

/** cargo zigbuild 的參數。 */
export function buildArgs({ manifest, target }) {
  return ['zigbuild', '--manifest-path', manifest, '--release', '--locked', '--no-default-features', ...BINS.flatMap(b => ['--bin', b]), '--target', target]
}

/** 讀 ELF 標頭，確認機器型別、靜態（沒有 PT_INTERP／PT_DYNAMIC）、不含視窗函式庫字串。 */
export function verifyElf(buf, arch = 'x86_64') {
  const problems = []
  const info = {}
  if (buf.length < 64 || buf.readUInt32BE(0) !== 0x7f454c46) return { ok: false, problems: ['不是 ELF 檔'], info }
  info.class64 = buf[4] === 2
  info.little = buf[5] === 1
  if (!info.class64 || !info.little) return { ok: false, problems: ['不是 64 位元小端 ELF'], info }
  info.machine = buf.readUInt16LE(18)
  const want = MACHINES[arch]
  if (info.machine !== want.code) problems.push(`機器型別不是 ${want.name}（${info.machine}）`)
  const phoff = Number(buf.readBigUInt64LE(32))
  const phentsize = buf.readUInt16LE(54)
  const phnum = buf.readUInt16LE(56)
  const types = []
  for (let i = 0; i < phnum; i++) types.push(buf.readUInt32LE(phoff + i * phentsize))
  info.hasInterp = types.includes(3)
  info.hasDynamic = types.includes(2)
  if (info.hasInterp) problems.push('含 PT_INTERP（動態連結器）')
  if (info.hasDynamic) problems.push('含 PT_DYNAMIC（動態段）')
  const text = (buf.toString('latin1').match(PRINTABLE_RUN) ?? []).join('\n')
  const lower = text.toLowerCase()
  const hit = (list, hay) => list.filter(([, re]) => re.test(hay)).map(([name]) => name)
  info.forbidden = [...new Set([...hit(FORBIDDEN, lower), ...hit(FORBIDDEN_CASED, text)])]
  if (info.forbidden.length) problems.push(`含不該有的字串：${info.forbidden.join('、')}`)
  return { ok: problems.length === 0, problems, info }
}

/** 找 PyPI ziglang 套件的資料夾（裡面有 zig 執行檔）；找不到回 null。 */
export function findPyZigDir() {
  const code = 'import ziglang,os;print(os.path.dirname(ziglang.__file__))'
  for (const [cmd, args] of [['py', ['-3.12']], ['python3', []], ['python', []]]) {
    const r = spawnSync(cmd, [...args, '-I', '-c', code], { encoding: 'utf8' })
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim()
  }
  return null
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const p = resolvePaths(opts)
  if (!opts.skipBuild) {
    // zig 在 PyPI 的 ziglang 套件裡：把它所在資料夾補進 PATH（已有 zig 就不動）
    // 出貨建置：build.rs 看到 ASN_SHIPPING_BUILD 又帶了 test-hooks feature 就在編譯期失敗（#2163 PR-3b）
    const env = { ...process.env, CARGO_TARGET_DIR: p.cargoTarget, ASN_SHIPPING_BUILD: '1' }
    if (spawnSync('zig', ['version'], { env }).status !== 0) {
      const dir = findPyZigDir()
      if (dir) env.PATH = dir + path.delimiter + (env.PATH || env.Path || '')
    }
    const r = spawnSync('cargo', buildArgs({ manifest: p.manifest, target: opts.target }), { stdio: 'inherit', env })
    if (r.error || r.status !== 0) {
      console.error('建置失敗。需要：rustup target add ' + opts.target + '、cargo install cargo-zigbuild、zig（pip install ziglang 後把 site-packages/ziglang 放進 PATH）')
      process.exit(r.status || 1)
    }
  }
  const arch = archOf(opts.target)
  fs.mkdirSync(p.outDir, { recursive: true })
  for (const { built, out } of p.files) {
    if (!fs.existsSync(built)) { console.error(`找不到編譯產物：${built}`); process.exit(1) }
    const buf = fs.readFileSync(built)
    const v = verifyElf(buf, arch)
    if (!v.ok) { console.error(`ELF 驗證失敗（${path.basename(out)}）：` + v.problems.join('；')); process.exit(1) }
    fs.copyFileSync(built, out)
    console.log(`產物：${out}`)
    console.log(`大小：${buf.length} 位元組`)
    console.log(`sha256：${sha256(buf)}`)
    console.log(`驗證：${MACHINES[arch].name} ELF、靜態連結、不含視窗函式庫字串`)
  }
}

if (isMainScript(import.meta.url)) main()
