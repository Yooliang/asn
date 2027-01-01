import fs from 'node:fs'
import readline from 'node:readline'

const load = name => JSON.parse(fs.readFileSync(new URL(`./mcode-acp/${name}.json`, import.meta.url), 'utf8'))
const seen = load('0.9.2')
const asks = load('ask-0.9.4')
const out = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
const say = (sessionId, text) => out({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
let left = null

readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params, result } = JSON.parse(line)
  if (!method) {
    if (!result.outcome.optionId?.endsWith(':cancel')) say(left.sessionId, `替你選了 ${result.outcome.optionId}`)
    if (left.breaks) return out({ id: left.prompt, error: { code: -32000, message: 'internal error' } })
    if (left.next) return ask(left.prompt, left.sessionId, left.next)
    left.rest.forEach(m => out(m.result ? { id: left.prompt, result: m.result } : m))
    return
  }
  if (method === 'initialize') return out({ id, result: seen.initialize.result })
  if (method === 'session/new') return out({ id, result: { sessionId: 'mvs_test' } })
  if (method !== 'session/prompt') return id != null && out({ id, error: { code: -32601, message: 'Method not found' } })
  const text = params.prompt.map(p => p.text).join('')
  const kind = /ASK (\w+)/.exec(text)?.[1]
  if (!kind) {
    say(params.sessionId, `收到：${/\[ASN_BODY\]\n(.*)/.exec(text)?.[1] ?? ''}`)
    return out({ id, result: { stopReason: 'end_turn' } })
  }
  if (text.includes('自己也列')) say(params.sessionId, '我看過了。\n\n[ASN_ASK]\n還要繼續嗎？\n1. 要\n2. 不要\n[ASN_ASK_END]')
  if (text.includes('先說一句')) say(params.sessionId, '我看過兩個畫面了。')
  const old = { id: 0, method: 'session/request_permission', params: { ...seen.questionnaire.params, sessionId: params.sessionId } }
  const steps = kind === 'old' ? [old, asks.single.at(-1)] : asks[kind]
  ask(id, params.sessionId, steps, { breaks: text.includes('壞掉'), next: text.includes('再問一題') ? asks.many : null })
})

function ask(prompt, sessionId, steps, more = {}) {
  const at = steps.findIndex(m => m.method === 'session/request_permission')
  left = { prompt, sessionId, rest: steps.slice(at + 1), ...more }
  steps.slice(0, at + 1).forEach(out)
}
