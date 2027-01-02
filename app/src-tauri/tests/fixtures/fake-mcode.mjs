import fs from 'node:fs'
import readline from 'node:readline'

const seen = JSON.parse(fs.readFileSync(new URL('./mcode-acp/effort-0.9.4.json', import.meta.url), 'utf8'))
const out = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
const opened = structuredClone(seen.session_new.result)
const model = opened.configOptions.find(o => o.category === 'model')
const effort = structuredClone(seen.set_m4.configOptions.find(o => o.category === 'thought_level'))
const levels = () => model.options.find(o => o.value === model.currentValue)._meta['minimax-code/model'].thinking.effortOptions
const now = () => ({ ...opened, configOptions: [...opened.configOptions.filter(o => o.category !== 'thought_level'), ...(levels() ? [effort] : [])] })

readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') return out({ id, result: seen.initialize.result })
  if (method === 'session/new' || method === 'session/load') return out({ id, result: now() })
  if (method === 'session/set_config_option') {
    const row = params.configId === model.id ? model : levels() && params.configId === effort.id ? effort : null
    if (!row?.options.some(o => o.value === params.value)) return out({ id, error: seen.set_bad.error })
    row.currentValue = params.value
    return out({ id, result: { configOptions: now().configOptions } })
  }
  if (method === 'session/prompt') {
    const text = `模型=${model.currentValue} 強度=${levels() ? effort.currentValue : '無'}`
    out({ method: 'session/update', params: { sessionId: opened.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
    return out({ id, result: { stopReason: 'end_turn' } })
  }
  if (id != null) out({ id, error: { code: -32601, message: `"Method not found": ${method}` } })
})
