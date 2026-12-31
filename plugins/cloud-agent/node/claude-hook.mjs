import fs from 'node:fs'
import path from 'node:path'
import { cfg, env, heldNameOf, makeLog } from './lib.mjs'
import { noteLimit, noteOk, noteTooFast } from './report-data.mjs'

const log = makeLog(path.join(cfg.home, 'hook.log'))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const LIMITS = new Set(['rate_limit', 'billing_error']), LOGINS = new Set(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold'])

function rowsOf(file) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (e) { if (e.code !== 'ENOENT') log(`transcript unreadable: ${e.code}`); return null }
  return text.split('\n').flatMap(line => { try { return line.trim() ? [JSON.parse(line)] : [] } catch { return [] } })
}

async function errorRow(file, prompt) {
  for (let tries = 0; tries < 8; tries++) {
    const rows = rowsOf(file) ?? []
    const from = rows.findLastIndex(r => r.type === 'user' && r.promptId === prompt)
    const row = from < 0 ? null : rows.slice(from + 1).findLast(r => r.type === 'assistant' && r.isApiErrorMessage)
    if (row) return row
    await sleep(250)
  }
  return null
}
async function noteRateLimit(name, h, file) {
  const row = await errorRow(file, h.prompt_id), info = row?.apiErrorParams?.rate_limit_info
  const spent = h.error === 'billing_error' || row?.apiError === 'usage_limit_reached' || info?.status === 'rejected' || /hit your\b.*\blimit/i.test(String(h.last_assistant_message ?? ''))
  if (spent) noteLimit(name, { until: Number(row?.quotaLimits?.resetsAt ?? info?.resetsAt) * 1000 })
  else noteTooFast(name)
}

async function onHook(h, name) {
  const event = h.hook_event_name
  if (event === 'Stop') noteOk(name)
  else if (event === 'StopFailure') {
    log(`turn failed: ${h.error} ${String(h.last_assistant_message ?? '').slice(0, 300)}`)
    if (LOGINS.has(h.error)) noteLimit(name, { login: true })
    else if (LIMITS.has(h.error)) await noteRateLimit(name, h, String(h.transcript_path ?? ''))
  }
}

const said = env('CLOUD_HOOK_NAME')
const name = said ? heldNameOf(said) : cfg.names[0]
const kept = process.argv[2]
try {
  const text = fs.readFileSync(kept ?? 0, 'utf8')
  if (kept) fs.unlinkSync(kept)
  if (cfg.names.includes(name)) await onHook(JSON.parse(text), name)
  else log(`ASN_CLOUD_NAMES 裡沒有「${name}」，這次不記`)
} catch (e) { log(`hook failed: ${e.message}`) }
