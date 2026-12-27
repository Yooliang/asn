import fs from 'node:fs'
import path from 'node:path'
import { cfg, env, makeLog, nameOf } from './lib.mjs'
import { noteLimit, noteOk, noteUsage } from './report-data.mjs'

const log = makeLog(path.join(cfg.home, 'hook.log'))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const LIMITS = new Set(['rate_limit', 'billing_error']), LOGINS = new Set(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold'])

function rowsOf(file) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (e) { if (e.code !== 'ENOENT') log(`transcript unreadable: ${e.code}`); return null }
  return text.split('\n').flatMap(line => { try { return line.trim() ? [JSON.parse(line)] : [] } catch { return [] } })
}
const spokenBy = rows => [...new Map(rows.filter(r => r.type === 'assistant' && r.message?.usage && r.message.model !== '<synthetic>').map(r => [r.message.id ?? r.uuid, r.message.usage])).values()]
const count = v => (Number.isFinite(v) && v > 0 ? v : 0)
const sum = (usages, ...keys) => usages.reduce((n, u) => n + keys.reduce((m, k) => m + count(u[k]), 0), 0)

function subagentRows(file) {
  const dir = path.join(file.replace(/\.jsonl$/, ''), 'subagents')
  let names = []
  try { names = fs.readdirSync(dir).filter(n => /^agent-.*\.jsonl$/.test(n)) } catch (e) { if (e.code !== 'ENOENT') log(`subagents unreadable: ${e.code}`) }
  return names.flatMap(n => spokenBy(rowsOf(path.join(dir, n)) ?? []))
}

function usageFrom(file) {
  const rows = rowsOf(file)
  const mine = spokenBy((rows ?? []).filter(r => !r.isSidechain))
  if (!mine.length) return null
  const last = mine.at(-1)
  return {
    startedAt: Date.parse(rows.find(r => r.timestamp)?.timestamp),
    contextUsed: sum([last], 'input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'),
    tokens: {
      new_tokens: sum(mine, 'input_tokens', 'cache_creation_input_tokens'), output_tokens: sum(mine, 'output_tokens'), cache_read_tokens: sum(mine, 'cache_read_input_tokens'),
      sub_tokens: sum(subagentRows(file), 'input_tokens', 'cache_creation_input_tokens', 'output_tokens'),
    },
    compact: rows.filter(r => r.type === 'system' && r.subtype === 'compact_boundary').length,
  }
}

async function resetAt(file, prompt) {
  for (let tries = 0; tries < 8; tries++) {
    const rows = rowsOf(file) ?? []
    const from = rows.findLastIndex(r => r.type === 'user' && r.promptId === prompt)
    const row = from < 0 ? null : rows.slice(from + 1).findLast(r => r.type === 'assistant' && r.isApiErrorMessage)
    if (row) return Number(row.quotaLimits?.resetsAt ?? row.apiErrorParams?.rate_limit_info?.resetsAt) * 1000
    await sleep(250)
  }
  return NaN
}

async function onHook(h, name) {
  const event = h.hook_event_name
  const file = String(h.transcript_path ?? '')
  if (event === 'Stop') {
    const usage = usageFrom(file)
    noteUsage(name, { model: h.model, cwd: h.cwd, contextLimit: h.context_window?.context_window_size, session: h.session_id, ...usage })
    noteOk(name)
  } else if (event === 'StopFailure') {
    log(`turn failed: ${h.error} ${String(h.last_assistant_message ?? '').slice(0, 300)}`)
    if (LOGINS.has(h.error)) noteLimit(name, { login: true })
    else if (LIMITS.has(h.error)) noteLimit(name, { until: await resetAt(file, h.prompt_id) })
  }
}

const said = env('CLOUD_HOOK_NAME')
const name = said ? nameOf(said) : cfg.names[0]
const kept = process.argv[2]
try {
  const text = fs.readFileSync(kept ?? 0, 'utf8')
  if (kept) fs.unlinkSync(kept)
  await onHook(JSON.parse(text), name)
} catch (e) { log(`hook failed: ${e.message}`) }
