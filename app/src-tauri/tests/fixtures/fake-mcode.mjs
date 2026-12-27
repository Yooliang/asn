import fs from 'node:fs'
import readline from 'node:readline'

const seen = JSON.parse(fs.readFileSync(new URL('./mcode-acp/0.9.2.json', import.meta.url), 'utf8'))
const withEffort = JSON.parse(fs.readFileSync(new URL('./mcode-acp/effort-0.9.2.json', import.meta.url), 'utf8')).set_m4.configOptions
const effort = structuredClone(withEffort.find(o => o.category === 'thought_level'))
const loggedOut = process.env.FAKE_MCODE === 'logged-out'
const out = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
const opened = structuredClone(seen.session_new.result)
const mode = opened.configOptions.find(o => o.id === 'permissionMode')
if (process.env.FAKE_MCODE) mode.currentValue = 'bypassPermissions'
const model = opened.configOptions.find(o => o.id === 'model')
if (process.env.FAKE_MCODE === 'renamed') mode.id = 'approvalMode'
const say = text => out({ method: 'session/update', params: { sessionId: opened.sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text } } } })
let waiting = null
let stuck = process.env.FAKE_MCODE === 'stuck-open'
let loaded = 0

readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params, result } = JSON.parse(line)
  if (!method) {
    const { prompt, kind } = waiting
    if (kind !== 'questionnaire') say(`${kind}=${result.outcome.optionId}`)
    return out({ id: prompt, result: { stopReason: 'end_turn' } })
  }
  if (method === 'initialize') return out({ id, result: seen.initialize.result })
  if (loggedOut) return out({ id, error: seen.session_new_logged_out.error })
  if (method === 'session/load') {
    loaded = 1
    return out({ id, result: process.env.FAKE_MCODE === 'bare-load' ? {} : opened })
  }
  if (method === 'session/new') return out({ id, result: opened })
  if (method === 'session/set_config_option') {
    if (params.configId === mode.id) {
      if (!stuck) mode.currentValue = params.value
      return out({ id, result: { configOptions: opened.configOptions } })
    }
    if (params.configId === effort.id) {
      effort.currentValue = params.value
      return out({ id, result: { configOptions: opened.configOptions } })
    }
    if (!model.options.some(o => o.value === params.value)) return out({ id, error: seen.session_set_model_bad.error })
    model.currentValue = params.value
    opened.configOptions = [...opened.configOptions.filter(o => o !== effort), ...(params.value === 'minimax/MiniMax-M4' ? [effort] : [])]
    if (process.env.FAKE_MCODE?.startsWith('flips')) mode.currentValue = 'bypassPermissions'
    if (process.env.FAKE_MCODE === 'flips-stuck') stuck = true
    return out({ id, result: { configOptions: opened.configOptions } })
  }
  if (method === 'session/prompt') {
    const text = params.prompt.map(p => p.text).join('')
    if (text.includes('換型號沒登入')) return out({ id, error: seen.prompt_not_synced.error })
    if (text.includes('改設定')) {
      mode.currentValue = 'bypassPermissions'
      const told = () => out({ method: 'session/update', params: { sessionId: opened.sessionId, update: { sessionUpdate: 'config_option_update', configOptions: opened.configOptions } } })
      if (text.includes('做到一半')) return told()
      say('先答')
      out({ id, result: { stopReason: 'end_turn' } })
      return setTimeout(told, 50)
    }
    const kind = ['permission_write', 'permission_read', 'permission_execute', 'questionnaire'].find(k => text.includes(k))
    if (!kind) {
      say(`用的是 ${model.currentValue} 權限=${mode.currentValue} 接回=${loaded} 強度=${opened.configOptions.includes(effort) ? effort.currentValue : '無'}`)
      out({ method: 'session/update', params: { ...seen.usage_update.params, sessionId: opened.sessionId } })
      return out({ id, result: { stopReason: 'end_turn' } })
    }
    waiting = { prompt: id, kind }
    return out({ id: `ask-${id}`, method: 'session/request_permission', params: { ...seen[kind].params, sessionId: opened.sessionId } })
  }
  if (id != null) out({ id, error: { code: -32601, message: 'Method not found' } })
})
