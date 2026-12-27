import fs from 'node:fs'
import path from 'node:path'
import { cfg, ensureDir, nameOf, oneAtATime, writeAtomic } from './lib.mjs'
import { isAsking, STALL_MS, turnOf } from './doing.mjs'

export const reportFile = path.join(cfg.home, 'report.json')
const HOUR_MS = 3_600_000, LONGEST_MS = 8 * 24 * HOUR_MS
const COUNT_MAX = 100_000_000, TOKEN_MAX = 1_000_000_000_000
export const SESSION_RE = /^[A-Za-z0-9_-]{8,80}$/
export const TOKEN_KEYS = ['new_tokens', 'output_tokens', 'cache_read_tokens', 'sub_tokens']

const whole = (v, max) => (Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : null)

function readAll() {
  try { const d = JSON.parse(fs.readFileSync(reportFile, 'utf8')); return d && typeof d === 'object' && !Array.isArray(d) ? d : {} } catch { return {} }
}
export const reportOf = name => readAll()[name] ?? {}
export function change(said, edit) {
  ensureDir(cfg.home)
  oneAtATime(reportFile, () => {
    const all = readAll(), name = nameOf(said)
    all[name] = edit(all[name] ?? {})
    writeAtomic(reportFile, JSON.stringify(all))
  })
}

export function moveReport(from, to) {
  if (!readAll()[from]) return
  oneAtATime(reportFile, () => {
    const { [from]: mine, ...rest } = readAll()
    writeAtomic(reportFile, JSON.stringify({ ...rest, [to]: mine }))
  })
}

export function noteUsage(name, { model, contextUsed, contextLimit, session, tokens, compact, cwd, startedAt }, now = Date.now()) {
  change(name, old => {
    const next = { ...old, at: now }
    if (model) next.model = String(model).slice(0, 60)
    if (cwd) next.cwd = String(cwd).slice(0, 260)
    if (Number.isFinite(startedAt)) next.started_at = startedAt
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

const TOO_FAST_MS = 5 * 60_000
export function noteTooFast(name, now = Date.now()) {
  change(name, old => ({ ...old, retry: { at: old.retry && !old.retry.cleared && now < old.retry.until + TOO_FAST_MS ? old.retry.at : now, until: now + TOO_FAST_MS } }))
}

export function noteQuota(name, windows, now = Date.now()) {
  const rows = windows.filter(w => Number.isFinite(w.used) && w.used >= 0 && w.used <= 100).map(w => ({
    window: w.window, left_pct: Math.round(100 - w.used), read_at: new Date(now).toISOString(),
    ...(Number.isFinite(w.until) && w.until > now ? { resets_at: new Date(w.until).toISOString() } : {}),
  }))
  if (rows.length) change(name, old => ({ ...old, quota: rows }))
}

export function noteOk(name, now = Date.now()) {
  const open = r => ['limit', 'retry'].filter(k => r[k] && !r[k].cleared)
  if (open(reportOf(name)).length) change(name, old => ({ ...old, ...Object.fromEntries(open(old).map(k => [k, { ...old[k], cleared: Math.min(now, old[k].until) }])) }))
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

function doingFields(name, now) {
  if (isAsking(name, now)) return { status: 'waiting', detail: '等你同意或回答' }
  const turn = turnOf(name, now)
  if (!turn) return {}
  if (now - turn.moved <= STALL_MS) return { status: 'busy' }
  return { status: 'busy', detail: `可能停住了，${clock(turn.moved, now)} 之後沒有新進度`, progress_at: turn.moved, ...(cfg.engine === 'claude' ? { state_source: 'claude-plugin' } : {}) }
}

export function rosterFields(name, now = Date.now()) {
  const r = reportOf(name), limit = limitNow(name, now)
  const used = r.context_used, size = r.context_limit
  return {
    ...(r.model ? { model: r.model } : {}),
    ...(used == null ? {} : { context_used: used }),
    ...(used == null || !size ? {} : { context_limit: size, context_pct: Math.min(100, Math.round(used * 100 / size)) }),
    ...(limit ? { status: limit.login ? 'login-required' : 'quota', detail: limitDetail(limit, now) } : doingFields(name, now)),
  }
}

export function usageRow(name, now = Date.now()) {
  const { usage } = reportOf(name)
  if (!usage) return null
  const { at, ...row } = usage
  return { ...row, age_s: Math.min(604_800, Math.max(0, Math.round((now - at) / 1000))) }
}
