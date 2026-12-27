import fs from 'node:fs'
import path from 'node:path'
import { api, cfg, env, makeLog, nameOf, writeAtomic } from './lib.mjs'
import { noteLimit, noteOk, noteUsage } from './report-data.mjs'

const log = makeLog(path.join(cfg.home, 'hook.log'))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const LOOK_MS = 1000, LONGEST_MS = 12 * 3_600_000, QUOTA_EVERY_MS = 5 * 60_000
const SPENT = new Set(['usage_limit_exceeded', 'api_key_spend_limit_exceeded', 'project_spend_limit_exceeded', 'organization_spend_limit_exceeded', 'gateway_spend_limit_exceeded'])
const WINDOW_NAMES = { 300: 'five_hour', 10080: 'weekly' }
const quotaFile = path.join(cfg.home, 'codex-quota.json')

function follow(file) {
  let at = 0, rest = Buffer.alloc(0)
  return () => {
    let fd
    try { fd = fs.openSync(file, 'r') } catch (e) { if (e.code === 'ENOENT') return []; throw e }
    try {
      const chunk = Buffer.alloc(Math.max(0, fs.fstatSync(fd).size - at))
      const got = fs.readSync(fd, chunk, 0, chunk.length, at)
      at += got
      const all = Buffer.concat([rest, chunk.subarray(0, got)])
      const end = all.lastIndexOf(10) + 1
      rest = all.subarray(end)
      return all.subarray(0, end).toString('utf8').split('\n').flatMap(line => { try { return line ? [JSON.parse(line)] : [] } catch { return [] } })
    } finally { fs.closeSync(fd) }
  }
}

const take = u => (u ? { input: u.input_tokens ?? 0, cached: u.cached_input_tokens ?? 0, output: u.output_tokens ?? 0 } : null)
const less = (a, b) => ({ input: a.input - b.input, cached: a.cached - b.cached, output: a.output - b.output })

function read(seen, row, turn) {
  const p = row.payload ?? {}
  if (row.type === 'session_meta') Object.assign(seen, { forked: !!p.forked_from_id, child: !!p.parent_thread_id || typeof p.source === 'object' })
  else if (row.type === 'compacted') seen.compact++
  else if (row.type !== 'event_msg') return
  else if (p.type === 'token_count') {
    const total = take(p.info?.total_token_usage), last = take(p.info?.last_token_usage)
    if (p.rate_limits) Object.assign(seen, { limits: p.rate_limits, limitsAt: row.timestamp })
    if (!total || !last) return
    if (!seen.total) seen.before = seen.forked ? less(total, last) : { input: 0, cached: 0, output: 0 }
    Object.assign(seen, { total, last, size: p.info.model_context_window })
  } else if ((p.type === 'task_complete' || p.type === 'turn_aborted') && p.turn_id === turn) seen.end = p
}

const alive = pid => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }

async function turnEnd(file, turn) {
  const more = follow(file), seen = { compact: 0 }, pid = Number(env('CLOUD_HOOK_PID')), until = Date.now() + LONGEST_MS
  for (;;) {
    const running = !pid || alive(pid)
    for (const row of more()) read(seen, row, turn)
    if (seen.end || !running || Date.now() > until) return seen
    await sleep(LOOK_MS)
  }
}

const windowsOf = limits => [limits?.primary, limits?.secondary].filter(w => w && Number.isFinite(w.used_percent) && w.window_minutes > 0)

function limitOf(end, limits) {
  const info = end.error?.codex_error_info
  const status = typeof info === 'object' && info ? Object.values(info)[0]?.http_status_code : null
  if (info === 'unauthorized' || status === 401) return { login: true }
  if (!SPENT.has(info)) return null
  const full = windowsOf(limits).filter(w => w.used_percent >= 100 && w.resets_at)
  return { until: full.length ? Math.max(...full.map(w => w.resets_at)) * 1000 : undefined }
}

async function reportQuota({ limits, limitsAt }) {
  const email = env('CLOUD_ACCOUNT'), windows = windowsOf(limits)
  if (env('CLOUD_VENDOR') !== 'codex' || !email || !windows.length) return
  let last = 0
  try { last = JSON.parse(fs.readFileSync(quotaFile, 'utf8')).at } catch {}
  if (Date.now() - last < QUOTA_EVERY_MS && !windows.some(w => w.used_percent >= 100)) return
  const rows = windows.map(w => ({ name: WINDOW_NAMES[w.window_minutes] ?? `w${w.window_minutes}`, left_pct: Math.max(0, Math.round(100 - w.used_percent)), resets_at: w.resets_at ? new Date(w.resets_at * 1000).toISOString() : null, read_at: limitsAt }))
  const r = await api('acct_report', { method: 'POST', body: { accounts: [{ vendor: 'codex', email, current: true, ...(limits.plan_type ? { plan: limits.plan_type } : {}), windows: rows }] } })
  if (r.dropped?.length) throw new Error('帳號額度沒被收下，請確認 ASN_CLOUD_ACCOUNT 是登入的信箱')
  writeAtomic(quotaFile, JSON.stringify({ at: Date.now() }))
}

async function onHook(h, said) {
  const event = h.hook_event_name
  if (event !== 'UserPromptSubmit') return
  const seen = await turnEnd(String(h.transcript_path ?? ''), h.turn_id)
  if (seen.child) return
  const name = nameOf(said)
  if (!seen.end) log(`turn ${h.turn_id} did not finish`)
  if (seen.total) {
    const own = less(seen.total, seen.before)
    noteUsage(name, { model: h.model, contextUsed: seen.last.input, contextLimit: seen.size, session: h.session_id, compact: seen.compact, tokens: { new_tokens: own.input - own.cached, output_tokens: own.output, cache_read_tokens: own.cached } })
  }
  if (seen.end?.error) {
    log(`turn failed: ${JSON.stringify(seen.end.error).slice(0, 400)}`)
    const limit = limitOf(seen.end, seen.limits)
    if (limit) noteLimit(name, limit)
  } else if (seen.end?.type === 'task_complete') noteOk(name)
  await reportQuota(seen)
}

const said = env('CLOUD_HOOK_NAME') || cfg.names[0]
const kept = process.argv[2]
try {
  const text = fs.readFileSync(kept ?? 0, 'utf8')
  if (kept) fs.unlinkSync(kept)
  await onHook(JSON.parse(text), said)
} catch (e) { log(`hook failed: ${e.message}`) }
