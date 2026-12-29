import fs from 'node:fs'
import path from 'node:path'
import { cfg, env, heldNameOf, makeLog, nameOf } from './lib.mjs'
import { noteLimit, noteOk, noteQuota, noteTooFast, noteUsage } from './report-data.mjs'
import { endAgent, endTurn, startAgent, startTurn } from './doing.mjs'
import { askOwner } from './asking.mjs'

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

const ONCE = [{ label: '同意這一次', kind: 'allow_once' }, { label: '拒絕', kind: 'deny' }]
const allow = input => ({ behavior: 'allow', ...(input ? { updatedInput: input } : {}) })
const DENIED = { behavior: 'deny', message: '主人在 ASN 按了拒絕。不要換別的方法做同一件事，先問清楚。' }
const inputText = input => Object.entries(input ?? {}).map(([k, v]) => `${k}：${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}`).join('\n')

async function answerQuestions(name, input) {
  const answers = {}
  for (const q of input.questions ?? []) {
    if (q.multiSelect || !q.options?.length || q.options.length > 8) return null
    const text = [q.question, ...q.options.filter(o => o.description).map(o => `・${o.label}：${o.description}`)].join('\n')
    const i = await askOwner(name, { text, options: [...q.options.map(o => ({ label: o.label })), { label: '都不是，我自己打字回' }] })
    if (i === null || i === q.options.length) return null
    answers[q.question] = q.options[i].label
  }
  return Object.keys(answers).length ? allow({ ...input, answers }) : null
}

async function decide(name, h) {
  const input = h.tool_input ?? {}, tool = h.tool_name
  if (tool === 'AskUserQuestion') return await answerQuestions(name, input)
  const plan = tool === 'ExitPlanMode'
  const text = plan ? `想照這份計畫開始做：\n${input.plan ?? ''}` : `想用 ${tool}\n${inputText(input)}`
  const i = await askOwner(name, { text, options: ONCE })
  return i === null ? null : i === 0 ? allow(plan ? input : null) : DENIED
}

function quotaFrom(limits) {
  const pick = (window, key) => { const w = limits[key]; return Number.isFinite(w?.used_percentage) ? [{ window, used: w.used_percentage, until: Number(w.resets_at) * 1000 }] : [] }
  return [...pick('five_hour', 'five_hour'), ...pick('weekly', 'seven_day')]
}

async function onHook(h, name) {
  const event = h.hook_event_name
  if (!event && h.rate_limits) { noteQuota(name, quotaFrom(h.rate_limits)); return }
  if (event === 'UserPromptSubmit') { startTurn(name, { transcript: h.transcript_path, prompt: h.prompt_id }); return }
  if (event === 'SubagentStart') { startAgent(name, { id: h.agent_id, kind: h.agent_type, transcript: h.transcript_path }); return }
  if (event === 'SubagentStop') { endAgent(name, h.agent_id); return }
  if (event === 'PermissionRequest') {
    const decision = await decide(name, h).catch(e => { log(`ask failed: ${e.message}`); return null })
    if (decision) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, decision } }))
    return
  }
  if (event === 'Stop' || event === 'StopFailure') endTurn(name, { prompt: h.prompt_id, background: h.background_tasks })
  const file = String(h.transcript_path ?? '')
  if (event === 'Stop') {
    const usage = usageFrom(file)
    noteUsage(name, { model: h.model, cwd: h.cwd, contextLimit: h.context_window?.context_window_size, session: h.session_id, ...usage })
    noteOk(name)
  } else if (event === 'StopFailure') {
    log(`turn failed: ${h.error} ${String(h.last_assistant_message ?? '').slice(0, 300)}`)
    if (LOGINS.has(h.error)) noteLimit(name, { login: true })
    else if (LIMITS.has(h.error)) await noteRateLimit(name, h, file)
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
