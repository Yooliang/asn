import fs from 'node:fs'
import path from 'node:path'
import { cfg, env, makeLog, nameOf } from './lib.mjs'
import { noteLimit, noteOk, noteUsage } from './report-data.mjs'

const log = makeLog(path.join(cfg.home, 'hook.log'))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const LOOK_MS = 250, LONGEST_MS = 5000
const SPENT = /status 402|out of credits|usage limit|usage-exhausted|spending[- ]limit|insufficient_quota/i

const table = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { if (e.code !== 'ENOENT') log(`${path.basename(file)} unreadable: ${e.code ?? 'not JSON'}`); return null } }

async function countsOf(dir, since) {
  for (const until = Date.now() + LONGEST_MS; ; await sleep(LOOK_MS)) {
    const usage = table(path.join(dir, 'usage.json')), signals = table(path.join(dir, 'signals.json'))
    const settled = Date.parse(usage?.updatedAt) >= since && signals?.turnCount >= usage.session?.turnCount
    if (settled || Date.now() > until) return { usage: settled ? usage.session : null, signals: settled ? signals : null }
  }
}

async function onHook(h, name) {
  if (h.subagentType) return
  const failed = String(h.errorDetails ?? h.lastAssistantMessage ?? '')
  if (h.hookEventName === 'stop' && h.reason === 'end_turn') {
    const dir = path.dirname(String(h.transcriptPath ?? '')), { usage, signals } = await countsOf(dir, Date.parse(h.timestamp))
    if (!usage) log('usage not written in time')
    noteUsage(name, {
      model: signals?.primaryModelId, cwd: h.cwd, startedAt: Date.parse(table(path.join(dir, 'summary.json'))?.created_at),
      contextUsed: signals?.contextTokensUsed, contextLimit: signals?.contextWindowTokens, compact: signals?.compactionCount,
      session: h.sessionId, tokens: usage && { new_tokens: usage.inputTokens - usage.cachedReadTokens, output_tokens: usage.outputTokens, cache_read_tokens: usage.cachedReadTokens },
    })
    noteOk(name)
  } else if (h.hookEventName === 'stop_failure') {
    log(`turn failed: ${h.error} ${failed.slice(0, 300)}`)
    if (h.error === 'authentication_failed') noteLimit(name, { login: true })
    else if (SPENT.test(failed)) noteLimit(name)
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
