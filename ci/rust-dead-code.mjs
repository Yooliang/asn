import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, root } from '../build/lib/root.mjs'

export const BASELINE = path.join(root, 'test', 'golden', 'rust-dead-code-baseline.json')
export const SRC_DIR = path.join(root, 'src-tauri', 'src')
export const MANIFEST = path.join(root, 'src-tauri', 'Cargo.toml')
export const UPDATE_CMD = 'node ../ci/rust-dead-code.mjs --update'
const NOTE = 'Rust 死碼棘輪（#5232）：warnings＝桌面版（預設 gui）cargo check --lib 的死碼警告，檔案 → 項目 → 處數；allows＝每個檔關掉死碼警告的屬性處數。兩邊都只准減少。重新產生（只減不增）：' + UPDATE_CMD

const byKey = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)
const sortNested = files => Object.fromEntries(Object.entries(files).sort(byKey).map(([f, o]) => [f, Object.fromEntries(Object.entries(o).sort(byKey))]))

function singularKind(kind, many) {
  if (!many) return kind
  const words = kind.split(' ')
  words[words.length - 1] = words[words.length - 1].replace(/s$/, '')
  return words.join(' ')
}

export function deadItemsOf(message) {
  const first = message.indexOf('`')
  if (first < 0) return []
  const names = [...message.matchAll(/`([^`]+)`/g)].map(m => m[1])
  const kind = singularKind(message.slice(0, first).trim(), names.length > 1)
  return names.map(n => `${kind} ${n}`)
}

export function parseCargoJson(text) {
  const files = {}
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue
    let msg
    try { msg = JSON.parse(line) } catch { continue }
    if (msg.reason !== 'compiler-message' || msg.message?.code?.code !== 'dead_code') continue
    const span = msg.message.spans.find(s => s.is_primary) ?? msg.message.spans[0]
    const file = span?.file_name?.split('\\').join('/')
    if (!file || !file.startsWith('src/')) continue
    for (const key of deadItemsOf(msg.message.message)) {
      const o = (files[file] ??= {})
      o[key] = (o[key] || 0) + 1
    }
  }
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

export function countDeadAllows(text) {
  let n = 0
  for (const m of text.matchAll(/#!?\[/g)) {
    const body = balancedFrom(text, m.index + m[0].length - 1)
    if (!body || !/^\s*(?:cfg_attr|allow|expect)\b/.test(body)) continue
    const hit = [...body.matchAll(/\b(?:allow|expect)\s*\(/g)].some(a => {
      const inner = balancedFrom(body, a.index + a[0].length - 1) ?? ''
      return inner.split(',').map(x => x.trim()).some(x => x === 'dead_code' || x === 'unused')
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
  return { warnings: j.warnings, allows: j.allows }
}

export function baselineText({ warnings, allows }) {
  return JSON.stringify({ note: NOTE, warnings: sortNested(warnings), allows: sortNested(allows) }, null, 2) + '\n'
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
  if (r.error || r.status !== 0) {
    const tail = String(r.stderr || '').split('\n').slice(-30).join('\n')
    throw new Error(`cargo check 沒有跑完（${r.error?.message || '結束碼 ' + r.status}），死碼數不出來：\n${tail}`)
  }
  return r.stdout
}

const line = x => `${x.file} ${x.item}：基準 ${x.base}，現在 ${x.now}`

export function reportLines(kind, { worse, better }) {
  const out = []
  if (worse.length) {
    out.push(kind === 'warnings'
      ? '新的 Rust 死碼（沒人呼叫的函式、常數、欄位、型別）。請刪掉；只給測試用的放進 #[cfg(test)]；別的平台才用的加上該平台的條件編譯。不要把它加進基準：'
      : '新的關閉死碼警告屬性（allow(dead_code)、allow(unused)）。請改成刪掉死碼或加條件編譯，不要加進基準：')
    out.push(...worse.map(x => '  ' + line(x)))
  }
  if (better.length) {
    out.push(`死碼${kind === 'warnings' ? '警告' : '屬性'}比基準少了，請執行 ${UPDATE_CMD}（或照下列刪掉基準裡的這幾筆）把基準縮小：`)
    out.push(...better.map(x => '  ' + line(x)))
  }
  return out
}

function argValue(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : null
}

if (isMainScript(import.meta.url)) {
  const from = argValue('--from')
  const cargoText = from ? fs.readFileSync(from, 'utf8') : runCargoCheck()
  const cur = { warnings: parseCargoJson(cargoText), allows: scanAllows() }
  if (process.argv.includes('--init')) {
    if (fs.existsSync(BASELINE)) { console.error('基準檔已存在；之後只能用 --update 縮減'); process.exit(1) }
    writeFileDeep(BASELINE, baselineText(cur))
    console.log(`已建立基準：死碼警告 ${totalOf(cur.warnings)} 處、關閉屬性 ${totalOf(cur.allows)} 處`)
  } else if (process.argv.includes('--update')) {
    const base = readBaseline()
    const next = { warnings: shrinkCounts(base.warnings, cur.warnings), allows: shrinkCounts(base.allows, cur.allows) }
    writeFileDeep(BASELINE, baselineText(next))
    console.log(`已更新 ${path.relative(process.cwd(), BASELINE)}：死碼警告 ${totalOf(next.warnings)} 處、關閉屬性 ${totalOf(next.allows)} 處`)
  } else {
    const base = readBaseline()
    const out = [...reportLines('warnings', compareCounts(base.warnings, cur.warnings)), ...reportLines('allows', compareCounts(base.allows, cur.allows))]
    console.log(`死碼警告 ${totalOf(cur.warnings)} 處（基準 ${totalOf(base.warnings)}）；關閉屬性 ${totalOf(cur.allows)} 處（基準 ${totalOf(base.allows)}）`)
    if (out.length) { console.error(out.join('\n')); process.exit(1) }
  }
}
