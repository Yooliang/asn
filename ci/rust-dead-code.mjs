import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, root } from '../build/lib/root.mjs'

export const BASELINE = path.join(root, 'test', 'golden', 'rust-dead-code-baseline.json')
export const BASELINE_WINDOWS = path.join(root, 'test', 'golden', 'rust-dead-code-baseline-windows.json')
export const SRC_DIR = path.join(root, 'src-tauri', 'src')
export const MANIFEST = path.join(root, 'src-tauri', 'Cargo.toml')
export const UPDATE_CMD = 'node ../ci/rust-dead-code.mjs --update'
const WINDOWS_UPDATE_CMD = 'node ../ci/rust-dead-code.mjs --platform windows --update'
export const TARGETS = {
  linux: { label: 'Linux', baseline: BASELINE, allows: true, update: UPDATE_CMD, note: 'Rust 死碼棘輪（#5232）：warnings＝桌面版（預設 gui）cargo check --lib 的死碼警告，檔案 → 項目名稱 → 處數；allows＝每個檔關掉死碼警告的屬性處數（allow 或 expect 裡的 dead_code、unused、warnings）。兩邊都只准減少。重新產生（只減不增，要在 Linux 的 app 資料夾裡跑）：' + UPDATE_CMD },
  windows: { label: 'Windows', baseline: BASELINE_WINDOWS, allows: false, update: WINDOWS_UPDATE_CMD, note: 'Rust 死碼棘輪 Windows 版（#5246）：warnings＝Windows 電腦版（預設 gui）cargo check --lib 的死碼警告，檔案 → 項目名稱 → 處數，只准減少。關掉死碼警告的屬性跟平台無關，由 Linux 那份基準守。重新產生（只減不增，要在 Windows 的 app 資料夾裡跑）：' + WINDOWS_UPDATE_CMD },
}

export const hostTarget = platform => platform === 'win32' ? 'windows' : platform

export function targetOf(arg) {
  const t = arg ?? 'linux'
  if (!Object.hasOwn(TARGETS, t)) throw new Error(`--platform 只認 ${Object.keys(TARGETS).join('、')}，沒有「${t}」`)
  return t
}

export function assertCanWrite(platform, wanted, from) {
  if (from || hostTarget(platform) === wanted) return
  const { label } = TARGETS[wanted]
  throw new Error(`基準記的是 ${label} 電腦版的死碼，別的系統算出來不一樣；請在 ${label} 上更新基準，或照紅燈訊息手動刪掉那幾筆`)
}

const byKey = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
const sortNested = files => Object.fromEntries(Object.entries(files).sort(byKey).map(([f, o]) => [f, Object.fromEntries(Object.entries(o).sort(byKey))]))

const primaryName = span => {
  const t = span.text?.[0]
  return t ? t.text.slice(t.highlight_start - 1, t.highlight_end - 1).trim() : ''
}

export function deadItemsOf(msg) {
  const names = msg.spans.filter(s => s.is_primary).map(primaryName)
  if (!names.length || names.some(n => !n)) throw new Error(`死碼警告「${msg.message}」找不到項目名稱，算不出死碼數；請把這則警告貼到 #5232 讓人修腳本`)
  return names
}

export function parseCargoJson(text) {
  const files = {}
  let finished = null
  const errors = []
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('{')) continue
    let msg
    try { msg = JSON.parse(line) } catch { throw new Error(`cargo 的輸出有一行不是完整的 JSON，算不出死碼數：${line.slice(0, 200)}`) }
    if (msg.reason === 'build-finished') finished = msg.success === true
    if (msg.reason !== 'compiler-message') continue
    if (msg.message?.level === 'error') errors.push(msg.message.rendered || msg.message.message)
    if (msg.message?.code?.code !== 'dead_code') continue
    for (const item of deadItemsOf(msg.message)) {
      const span = msg.message.spans.find(s => s.is_primary && primaryName(s) === item)
      const file = span.file_name.split('\\').join('/')
      if (!file.startsWith('src/')) throw new Error(`死碼警告的位置 ${file} 不在 src/ 底下，腳本認不得這個路徑，算不出死碼數`)
      const o = (files[file] ??= {})
      o[item] = (o[item] || 0) + 1
    }
  }
  if (finished !== true) throw new Error(`cargo check 沒有成功結束，算不出死碼數。請先修好編譯錯誤：\n${errors.join('\n') || '（輸出裡沒有 build-finished 這一行，可能不是 cargo check --message-format=json 的輸出）'}`)
  return sortNested(files)
}

function balancedFrom(text, open) {
  const close = text[open] === '[' ? ']' : ')'
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const c = text[i]
    if (c === '"') { i = text.indexOf('"', i + 1); if (i < 0) return null; continue }
    if (c === text[open]) depth++
    else if (c === close && --depth === 0) return text.slice(open + 1, i)
  }
  return null
}

export function maskRust(text) {
  const out = text.split('')
  const blank = (i, j) => { for (let k = i; k < j; k++) if (out[k] !== '\n') out[k] = ' ' }
  let i = 0
  while (i < text.length) {
    const c = text[i], d = text[i + 1]
    if (c === '/' && d === '/') { const e = text.indexOf('\n', i); const j = e < 0 ? text.length : e; blank(i, j); i = j; continue }
    if (c === '/' && d === '*') {
      let depth = 1, j = i + 2
      while (j < text.length && depth) { if (text[j] === '/' && text[j + 1] === '*') { depth++; j += 2 } else if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2 } else j++ }
      blank(i, j); i = j; continue
    }
    const raw = /^b?r(#*)"/.exec(text.slice(i, i + 40))
    if (raw && !/\w/.test(text[i - 1] || '')) {
      const end = '"' + raw[1]
      const e = text.indexOf(end, i + raw[0].length)
      const j = e < 0 ? text.length : e + end.length
      blank(i, j); i = j; continue
    }
    if (c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      blank(i, j + 1); i = j + 1; continue
    }
    if (c === "'") {
      const ch = /^'(?:\\u\{[0-9a-fA-F]+\}|\\.|[^\\'\n])'/.exec(text.slice(i, i + 12))
      if (ch) { blank(i, i + ch[0].length); i += ch[0].length; continue }
    }
    i++
  }
  return out.join('')
}

const SILENCERS = new Set(['dead_code', 'unused', 'warnings'])

export function countDeadAllows(text) {
  const src = maskRust(text)
  let n = 0
  for (const m of src.matchAll(/#\s*!?\s*\[/g)) {
    const body = balancedFrom(src, m.index + m[0].length - 1)
    if (!body || !/^\s*(?:cfg_attr|allow|expect)\b/.test(body)) continue
    const hit = [...body.matchAll(/\b(?:allow|expect)\s*\(/g)].some(a => {
      const inner = balancedFrom(body, a.index + a[0].length - 1) ?? ''
      return inner.split(',').map(x => x.trim()).some(x => SILENCERS.has(x))
    })
    if (hit) n++
  }
  return n
}

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])

export function scanAllows(dir = SRC_DIR) {
  const out = {}
  for (const f of walk(dir).sort()) {
    if (!f.endsWith('.rs')) continue
    const n = countDeadAllows(fs.readFileSync(f, 'utf8'))
    if (n) out['src/' + path.relative(dir, f).split(path.sep).join('/')] = { 'allow dead_code': n }
  }
  return out
}

export function readBaseline(file = BASELINE) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'))
  return { warnings: j.warnings, allows: j.allows ?? {} }
}

export function baselineText({ warnings, allows }, target = 'linux') {
  const t = TARGETS[target]
  const body = { note: t.note, warnings: sortNested(warnings) }
  if (t.allows) body.allows = sortNested(allows)
  return JSON.stringify(body, null, 2) + '\n'
}

export function compareCounts(base, cur) {
  const worse = [], better = []
  for (const [f, o] of Object.entries(cur)) for (const [k, n] of Object.entries(o)) {
    const b = base[f]?.[k] ?? 0
    if (n > b) worse.push({ file: f, item: k, base: b, now: n })
  }
  for (const [f, o] of Object.entries(base)) for (const [k, b] of Object.entries(o)) {
    const n = cur[f]?.[k] ?? 0
    if (n < b) better.push({ file: f, item: k, base: b, now: n })
  }
  return { worse, better }
}

export function shrinkCounts(base, cur) {
  const out = {}
  for (const [f, o] of Object.entries(base)) for (const [k, b] of Object.entries(o)) {
    const n = Math.min(b, cur[f]?.[k] ?? 0)
    if (n > 0) (out[f] ??= {})[k] = n
  }
  return out
}

export const totalOf = files => Object.values(files).reduce((a, o) => a + Object.values(o).reduce((x, y) => x + y, 0), 0)

export function runCargoCheck(manifest = MANIFEST) {
  const r = spawnSync('cargo', ['check', '--lib', '--message-format=json', '--manifest-path', manifest], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 })
  if (r.error) throw new Error(`叫不起 cargo，算不出死碼數；請確認這台有裝 Rust（原始錯誤：${r.error.message}）`)
  return r.stdout
}

export function rustcVersion() {
  const r = spawnSync('rustc', ['--version'], { encoding: 'utf8' })
  return r.error ? '（查不到 rustc 版本）' : r.stdout.trim()
}

const line = x => `${x.file} ${x.item}：基準 ${x.base}，現在 ${x.now}`

export function reportLines(kind, { worse, better }, target = 'linux') {
  const t = TARGETS[target]
  const out = []
  if (worse.length) {
    out.push(kind === 'warnings'
      ? '新的 Rust 死碼（沒人呼叫的函式、常數、欄位、型別）。請刪掉；只給測試用的放進 #[cfg(test)]；別的平台才用的加上該平台的條件編譯。搬檔或改名也算新的，請順手刪掉死碼。不要把它加進基準：'
      : '新的關閉死碼警告屬性（allow 或 expect 裡的 dead_code、unused、warnings）。請改成刪掉死碼或加條件編譯，不要加進基準：')
    out.push(...worse.map(x => '  ' + line(x)))
  }
  if (better.length) {
    out.push(`死碼${kind === 'warnings' ? '警告' : '屬性'}比基準少了，請在 ${t.label} 上、app 資料夾裡執行 ${t.update}（或照下列手動刪掉基準裡的這幾筆）把基準縮小：`)
    out.push(...better.map(x => '  ' + line(x)))
  }
  return out
}

export function platformNote(platform, fromFile, wanted = 'linux') {
  if (hostTarget(platform) === wanted || fromFile) return null
  const { label } = TARGETS[wanted]
  return `這台是 ${platform}，不是 ${label}：基準記的是 ${label} 桌面版的死碼，下面列的差異可能只是平台不同（有些程式只在 ${label} 那條路用到），不要照著刪；以 CI 的結果為準，或到 ${label} 上再跑一次。`
}

function argValue(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : null
}

function main() {
  const target = targetOf(process.argv.includes('--platform') ? argValue('--platform') ?? '' : undefined)
  const t = TARGETS[target]
  const from = argValue('--from')
  if (process.argv.includes('--init') || process.argv.includes('--update')) assertCanWrite(process.platform, target, from)
  const cur = { warnings: parseCargoJson(from ? fs.readFileSync(from, 'utf8') : runCargoCheck()), allows: t.allows ? scanAllows() : {} }
  const counts = x => `死碼警告 ${totalOf(x.warnings)} 處` + (t.allows ? `、關閉屬性 ${totalOf(x.allows)} 處` : '')
  if (process.argv.includes('--init')) {
    if (fs.existsSync(t.baseline)) throw new Error('基準檔已存在；之後只能用 --update 縮減')
    writeFileDeep(t.baseline, baselineText(cur, target))
    console.log(`已建立 ${t.label} 基準：${counts(cur)}`)
    return 0
  }
  const base = readBaseline(t.baseline)
  if (process.argv.includes('--update')) {
    const next = { warnings: shrinkCounts(base.warnings, cur.warnings), allows: shrinkCounts(base.allows, cur.allows) }
    writeFileDeep(t.baseline, baselineText(next, target))
    console.log(`已更新 ${path.relative(process.cwd(), t.baseline)}：${counts(next)}`)
    return 0
  }
  const out = [...reportLines('warnings', compareCounts(base.warnings, cur.warnings), target), ...(t.allows ? reportLines('allows', compareCounts(base.allows, cur.allows), target) : [])]
  console.log(`${t.label}：死碼警告 ${totalOf(cur.warnings)} 處（基準 ${totalOf(base.warnings)}）` + (t.allows ? `；關閉屬性 ${totalOf(cur.allows)} 處（基準 ${totalOf(base.allows)}）` : '') + `；${from ? '讀 ' + from : rustcVersion()}`)
  if (!out.length) return 0
  const note = platformNote(process.platform, from, target)
  console.error((note ? [note, ...out] : out).join('\n'))
  return 1
}

if (isMainScript(import.meta.url)) {
  try { process.exitCode = main() } catch (e) { console.error(e.message); process.exitCode = 1 }
}
