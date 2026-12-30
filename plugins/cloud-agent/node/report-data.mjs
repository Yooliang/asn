import fs from 'node:fs'
import path from 'node:path'
import { cfg, ensureDir, nameOf, oneAtATime, writeAtomic } from './lib.mjs'

export const reportFile = path.join(cfg.home, 'report.json')
const HOUR_MS = 3_600_000, LONGEST_MS = 8 * 24 * HOUR_MS

function readAll() {
  try { const d = JSON.parse(fs.readFileSync(reportFile, 'utf8')); return d && typeof d === 'object' && !Array.isArray(d) ? d : {} } catch { return {} }
}
export const reportOf = name => readAll()[name] ?? {}
function change(said, edit) {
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

export function rosterFields(name, now = Date.now()) {
  const limit = limitNow(name, now)
  return limit ? { status: limit.login ? 'login-required' : 'quota', detail: limitDetail(limit, now) } : {}
}
