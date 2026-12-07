// 開發小工具：看 ASN 裡兩段函式是不是在做同一件事。只出「候選」，不擋 PR，不隨版發出。
//   node run.mjs calibrate --repo <ASN repo> [--dry]
//   node run.mjs pairs <pairs.json> --repo <ASN repo> [--dry] [--conc 4]
// --dry：只取原始碼、估 token，不連網、不需要金鑰。
// 網址與金鑰只從同資料夾 .env（DUPCHECK_RELAY_URL、DUPCHECK_RELAY_KEY）或同名環境變數讀；這個檔不存、不印金鑰。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { extractFn } from './extract.mjs'
import { askPair } from './client.mjs'

export const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url))
export const CALIBRATED_MAX_AGE_MS = 24 * 3600 * 1000
export const EXIT = { ok: 0, fail: 1, usage: 2, noKey: 3, notCalibrated: 4 }

/** 期望 vs 後台判定：same 要 same、diff 要 diff、soft（名字像但規則不同）只要不是 diff 就算過；沒有期望的是候選 */
export function grade(expect, verdict) {
  if (expect === 'same') return verdict === 'same' ? 'ok' : verdict === 'unsure' ? 'miss' : 'WRONG'
  if (expect === 'diff') return verdict === 'diff' ? 'ok' : verdict === 'unsure' ? 'miss' : 'FALSE-POSITIVE'
  if (expect === 'soft') return verdict === 'diff' ? 'WRONG' : 'ok'
  return '候選'
}

/** 校準通過：沒有 WRONG／FALSE-POSITIVE／錯誤列，且 same 類全 ok */
export function calibrationPassed(rows) {
  if (!rows.length || rows.some(r => r.error)) return false
  if (rows.some(r => r.grade === 'WRONG' || r.grade === 'FALSE-POSITIVE')) return false
  return rows.filter(r => r.expect === 'same').every(r => r.grade === 'ok')
}

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length)
  let next = 0
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i) } }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
  return out
}

const cell = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
const where = x => (x ? `${x.file}:${x.line}${x.truncated ? '（原始碼取到上限）' : ''}` : '—')

export function renderReport({ title, at, model, rows }) {
  const head = [
    `# ${title}`,
    '',
    '> 只當候選：這份報告是模型的判斷，不是結論；要不要合併成一份，由人看過原始碼再決定。',
    `> 時間：${at}　模型：${model || '—'}`,
    '',
    '| # | a | b | 來源 | 期望 | verdict | p | 對照 |',
    '|---|---|---|---|---|---|---|---|',
  ]
  const lines = rows.map((r, i) => {
    const src = `${where(r.a)} ↔ ${where(r.b)}${r.sent?.truncated ? '（送出時截斷）' : ''}`
    return `| ${i + 1} | ${cell(r.aName)} | ${cell(r.bName)} | ${cell(r.error ? `${src}　錯誤：${r.error}` : src)} | ${cell(r.expect ?? '—')} | ${cell(r.sent?.verdict ?? '—')} | ${r.sent?.p ?? '—'} | ${cell(r.error ? 'ERR' : r.grade)} |`
  })
  return [...head, ...lines, ''].join('\n')
}

export function parseEnvFile(text) {
  const out = {}
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(raw)
    if (!m) continue
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return out
}

/** 環境變數優先，其次同資料夾 .env；回 { url, key }（可能是空字串） */
export function loadConfig({ env = process.env, dir = TOOL_DIR } = {}) {
  let file = {}
  try { file = parseEnvFile(fs.readFileSync(path.join(dir, '.env'), 'utf8')) } catch { /* 沒有 .env 是正常的，改看環境變數 */ }
  return { url: env.DUPCHECK_RELAY_URL || file.DUPCHECK_RELAY_URL || '', key: env.DUPCHECK_RELAY_KEY || file.DUPCHECK_RELAY_KEY || '' }
}

export function parseArgs(argv) {
  const o = { cmd: argv[0], file: null, repo: null, dry: false, conc: 4 }
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry') o.dry = true
    else if (a === '--repo') o.repo = argv[++i]
    else if (a === '--conc') o.conc = Math.max(1, parseInt(argv[++i], 10) || 4)
    else if (!a.startsWith('--') && !o.file) o.file = a
  }
  return o
}

function checkCalibrated(dir, now) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'calibrated.json'), 'utf8'))
    const age = now - Date.parse(j.at)
    return Number.isFinite(age) && age >= 0 && age <= CALIBRATED_MAX_AGE_MS
  } catch { return false }
}

const estTokens = s => Math.ceil(String(s).length / 3)

/**
 * 主流程；回結束碼，不直接結束程序。opts 供測試注入：env、dir、fetchImpl、now、log。
 */
export async function main(argv, opts = {}) {
  const { env = process.env, dir = TOOL_DIR, fetchImpl, now = Date.now(), log = console.log } = opts
  const o = parseArgs(argv)
  if (!['calibrate', 'pairs'].includes(o.cmd) || !o.repo || (o.cmd === 'pairs' && !o.file)) {
    log('用法：node run.mjs calibrate --repo <ASN repo> [--dry]\n      node run.mjs pairs <pairs.json> --repo <ASN repo> [--dry] [--conc 4]')
    return EXIT.usage
  }
  const specs = JSON.parse(fs.readFileSync(o.cmd === 'calibrate' ? path.join(dir, 'calibration.json') : o.file, 'utf8'))
  const rows = specs.map(s => {
    const row = { expect: s.expect, note: s.note, aName: s.a.name, bName: s.b.name }
    try { row.a = extractFn(o.repo, s.a); row.b = extractFn(o.repo, s.b) } catch (err) { row.error = err.message }
    return row
  })

  if (o.dry) {
    let total = 0
    rows.forEach((r, i) => {
      const t = r.error ? 0 : estTokens(r.a.source) + estTokens(r.b.source)
      total += t
      log(`${i + 1}. ${r.aName} ↔ ${r.bName}　${r.error ? `取不到：${r.error}` : `約 ${t} token${r.a.truncated || r.b.truncated ? '（有取到上限）' : ''}`}`)
    })
    log(`共 ${rows.length} 對，估計 ${total} token（--dry：沒有連網）`)
    return rows.some(r => r.error) ? EXIT.fail : EXIT.ok
  }

  const { url, key } = loadConfig({ env, dir })
  if (!url || !key) {
    log('缺少後台網址或金鑰：請在同資料夾 .env 設 DUPCHECK_RELAY_URL、DUPCHECK_RELAY_KEY（金鑰向領隊要），或設同名環境變數。')
    return EXIT.noKey
  }
  if (o.cmd === 'pairs' && !checkCalibrated(dir, now)) {
    log('先跑 calibrate 且判對才能跑候選（找不到 24 小時內的校準紀錄）。')
    return EXIT.notCalibrated
  }

  let fatal = null
  await mapLimit(rows, o.conc, async row => {
    if (row.error || fatal) return
    try {
      row.sent = await askPair({ url, key, a: row.a, b: row.b, fetchImpl })
      row.grade = grade(row.expect, row.sent.verdict)
    } catch (err) {
      row.error = err.message
      if (err.status === 404 || err.status === 429) fatal = err.message
    }
  })

  const model = rows.find(r => r.sent)?.sent.model ?? ''
  const at = new Date(now).toISOString()
  const report = renderReport({ title: o.cmd === 'calibrate' ? '重複函式對照組報告' : '重複函式候選報告', at, model, rows })
  const outDir = path.join(dir, 'out')
  fs.mkdirSync(outDir, { recursive: true })
  const reportFile = path.join(outDir, `${o.cmd}-${at.replace(/[:.]/g, '-')}.md`)
  fs.writeFileSync(reportFile, report)
  log(report)
  log(`報告：${reportFile}`)

  if (o.cmd === 'calibrate' && !fatal && calibrationPassed(rows)) {
    fs.writeFileSync(path.join(outDir, 'calibrated.json'), JSON.stringify({ at, model, rows: rows.length }, null, 2) + '\n')
    log('對照組全部判對，已記下校準紀錄（24 小時內可跑候選）。')
  } else if (o.cmd === 'calibrate') {
    log('對照組沒有全部判對，不記校準紀錄。')
  }
  if (fatal) { log(`中止：${fatal}`); return EXIT.fail }
  return rows.some(r => r.error) ? EXIT.fail : EXIT.ok
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code }, err => { console.error(`失敗：${err.message}`); process.exitCode = EXIT.fail })
}
