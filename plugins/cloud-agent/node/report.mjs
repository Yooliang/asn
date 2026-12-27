import fs from 'node:fs'
import path from 'node:path'
import { cfg, ensureDir, Fail, writeAtomic } from './lib.mjs'

export const reportFile = path.join(cfg.home, 'report.json')
const HOUR_MS = 3_600_000, LONGEST_MS = 8 * 24 * HOUR_MS
const COUNT_MAX = 100_000_000, TOKEN_MAX = 1_000_000_000_000
const SESSION_RE = /^[A-Za-z0-9_-]{8,80}$/
const TOKEN_KEYS = ['new_tokens', 'output_tokens', 'cache_read_tokens', 'sub_tokens']
const USAGE = `用法：
  node report.mjs usage [--as <名字>] [--model <型號>] [--context-used <N>] [--context-limit <N>] [--session <對話編號> --new <N> --output <N> --cache-read <N> [--sub <N>] [--compact <N>]]
  node report.mjs limit [--as <名字>] [--until <ISO 時間或 epoch 秒>] [--login]
  node report.mjs ok [--as <名字>]`

const whole = (v, max) => (Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : null)

function readAll() {
  try { const d = JSON.parse(fs.readFileSync(reportFile, 'utf8')); return d && typeof d === 'object' && !Array.isArray(d) ? d : {} } catch { return {} }
}
export const reportOf = name => readAll()[name] ?? {}
export function change(name, edit) {
  ensureDir(cfg.home)
  const all = readAll()
  all[name] = edit(all[name] ?? {})
  writeAtomic(reportFile, JSON.stringify(all))
}

export function noteUsage(name, { model, contextUsed, contextLimit, session, tokens, compact }, now = Date.now()) {
  change(name, old => {
    const next = { ...old, at: now }
    if (model) next.model = String(model).slice(0, 60)
    if (contextUsed !== undefined) next.context_used = whole(contextUsed, COUNT_MAX)
    if (contextLimit !== undefined) next.context_limit = whole(contextLimit, COUNT_MAX) || null
    if (session && tokens) {
      const counts = Object.fromEntries(TOKEN_KEYS.map(k => [k, whole(tokens[k] ?? 0, TOKEN_MAX)]))
      if (SESSION_RE.test(session) && !Object.values(counts).includes(null)) next.usage = { session_id: session, ...counts, ...(compact === undefined ? { compact_none: true } : { compact: whole(compact, 100_000) }), at: now }
    }
    return next
  })
}

export function noteLimit(name, { until, login = false } = {}, now = Date.now()) {
  const known = Number.isFinite(until) && until > now && until <= now + LONGEST_MS
  change(name, old => {
    const before = old.limit && !old.limit.cleared && old.limit.login === login ? old.limit : null
    return { ...old, limit: { login, at: before?.at ?? now, until: known ? until : now + HOUR_MS, known } }
  })
}

export function noteOk(name, now = Date.now()) {
  const { limit } = reportOf(name)
  if (limit && !limit.cleared) change(name, old => ({ ...old, limit: { ...old.limit, cleared: Math.min(now, old.limit.until) } }))
}

export function limitNow(name, now = Date.now()) {
  const { limit } = reportOf(name)
  return limit && !limit.cleared && now < limit.until ? limit : null
}

const clock = (ms, now) => {
  const at = t => new Date(t + 8 * HOUR_MS).toISOString()
  return (at(ms).slice(0, 10) === at(now).slice(0, 10) ? '' : `${Number(at(ms).slice(5, 7))}/${Number(at(ms).slice(8, 10))} `) + at(ms).slice(11, 16)
}
export function limitDetail(limit, now = Date.now()) {
  if (limit.login) return '登入失效，要重新登入'
  return limit.known ? `額度用完，台北時間 ${clock(limit.until, now)} 重置` : '額度用完'
}
export function limitNotice(name, limit, now = Date.now()) {
  if (limit.login) return `${name} 登入失效，要等主人重新登入；信已收到，登入好後會處理。`
  return limit.known ? `${name} 額度用完，約 ${clock(limit.until, now)}（台北）重置；信已收到，重置後會處理。` : `${name} 額度用完，還不知道什麼時候恢復；信已收到，恢復後會處理。`
}

export function rosterFields(name, now = Date.now()) {
  const r = reportOf(name), limit = limitNow(name, now)
  const used = r.context_used, size = r.context_limit
  return {
    ...(r.model ? { model: r.model } : {}),
    ...(used == null ? {} : { context_used: used }),
    ...(used == null || !size ? {} : { context_limit: size, context_pct: Math.min(100, Math.round(used * 100 / size)) }),
    ...(limit ? { status: limit.login ? 'login-required' : 'quota', detail: limitDetail(limit, now) } : {}),
  }
}

export function usageRow(name, now = Date.now()) {
  const { usage } = reportOf(name)
  if (!usage) return null
  const { at, ...row } = usage
  return { ...row, age_s: Math.min(604_800, Math.max(0, Math.round((now - at) / 1000))) }
}

function main(argv) {
  const [what, ...rest] = argv
  const a = {}
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i]
    if (k === '--login') { a.login = true; continue }
    if (!/^--(as|model|context-used|context-limit|session|new|output|cache-read|sub|compact|until)$/.test(k) || i + 1 >= rest.length) throw new Fail(1, `不認得的參數，或少了內容：${k}\n${USAGE}`)
    a[k.slice(2)] = rest[++i]
  }
  const name = a.as ?? cfg.names[0]
  if (!cfg.names.includes(name)) throw new Fail(1, `ASN_CLOUD_NAMES 裡沒有「${name}」`)
  const num = k => {
    if (a[k] === undefined) return undefined
    if (!/^\d+$/.test(a[k])) throw new Fail(1, `--${k} 要是整數`)
    return Number(a[k])
  }
  if (what === 'usage') {
    const tokens = { new_tokens: num('new'), output_tokens: num('output'), cache_read_tokens: num('cache-read'), sub_tokens: num('sub') ?? 0 }
    if (a.session && (!SESSION_RE.test(a.session) || TOKEN_KEYS.some(k => tokens[k] === undefined))) throw new Fail(1, `--session 要是 8 到 80 個英數字，並且同時給 --new、--output、--cache-read\n${USAGE}`)
    noteUsage(name, { model: a.model, contextUsed: num('context-used'), contextLimit: num('context-limit'), session: a.session, tokens, compact: num('compact') })
  } else if (what === 'limit') {
    const until = a.until === undefined ? undefined : /^\d+$/.test(a.until) ? Number(a.until) * 1000 : Date.parse(a.until)
    if (Number.isNaN(until)) throw new Fail(1, '--until 看不懂，要寫 ISO 時間或 epoch 秒')
    noteLimit(name, { until, login: !!a.login })
  } else if (what === 'ok') noteOk(name)
  else throw new Fail(1, USAGE)
  console.log(`noted ${what} ${name}`)
}

if (process.argv[1] && path.basename(process.argv[1]) === 'report.mjs') {
  try { main(process.argv.slice(2)) } catch (e) { console.error(e.message); process.exitCode = e.code ?? 4 }
}
