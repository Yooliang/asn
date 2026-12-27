import fs from 'node:fs'
import readline from 'node:readline'

const seen = JSON.parse(fs.readFileSync(new URL('./mcode-acp/0.9.2.json', import.meta.url), 'utf8'))
const withEffort = JSON.parse(fs.readFileSync(new URL('./mcode-acp/effort-0.9.2.json', import.meta.url), 'utf8')).set_m4.configOptions
const effort = structuredClone(withEffort.find(o => o.category === 'thought_level'))
const children = JSON.parse(fs.readFileSync(new URL('./mcode-acp/delegation-0.9.2.json', import.meta.url), 'utf8'))
let child = 0
const longJob = { on: false, words: 0, prompt: null, parent: null }
const member = status => ({ snapshot: { ...children.snapshots[1].snapshot, members: children.snapshots[1].snapshot.members.map(m => ({ ...m, status })) } })
const loggedOut = process.env.FAKE_MCODE === 'logged-out'
const out = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
const opened = structuredClone(seen.session_new.result)
const model = opened.configOptions.find(o => o.id === 'model')
const say = text => out({ method: 'session/update', params: { sessionId: opened.sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text } } } })
let waiting = null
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
    return out({ id, result: opened })
  }
  if (method === 'session/new') return out({ id, result: opened })
  if (method === 'session/set_config_option') {
    if (params.configId === effort.id) {
      effort.currentValue = params.value
      return out({ id, result: { configOptions: opened.configOptions } })
    }
    if (!model.options.some(o => o.value === params.value)) return out({ id, error: seen.session_set_model_bad.error })
    model.currentValue = params.value
    opened.configOptions = [...opened.configOptions.filter(o => o !== effort), ...(params.value === 'minimax/MiniMax-M4' ? [effort] : [])]
    return out({ id, result: { configOptions: opened.configOptions } })
  }
  if (method === 'mcode/session/delegation/get') return out({ id, result: longJob.words ? member(longJob.on ? 'running' : 'stopped') : children.snapshots[child] })
  if (method === 'mcode/session/delegation/transcript') {
    if (!longJob.stuck) longJob.words++
    return out({ id, result: { targetSessionId: params.targetSessionId, updates: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `做到 ${longJob.words}` } }], hasMore: true } })
  }
  if (method === 'mcode/session/delegation/stop') {
    longJob.on = false
    return out({ id, result: { receipt: { rootStopped: true } } })
  }
  if (method === 'session/cancel') return longJob.prompt && out({ id: longJob.prompt, result: { stopReason: 'cancelled' } })
  if (method === 'session/prompt') {
    const text = params.prompt.map(p => p.text).join('')
    if (text.includes('子代理做很久')) {
      Object.assign(longJob, { on: true, words: 1, stuck: text.includes('卡住'), prompt: id })
      out({ method: 'session/update', params: { sessionId: opened.sessionId, update: children.steps.find(s => s.rawOutput) } })
      if (!text.includes('叫停') && !longJob.stuck) setTimeout(() => { longJob.on = false; say('子代理做完了'); out({ id, result: { stopReason: 'end_turn' } }) }, 3000)
      return
    }
    if (text.includes('開子代理')) {
      const next = i => {
        if (i === children.steps.length) return out({ id, result: children.prompt })
        child = i
        out({ method: 'session/update', params: { sessionId: opened.sessionId, update: children.steps[i] } })
        setTimeout(next, 60, i + 1)
      }
      return next(0)
    }
    if (text.includes('換型號沒登入')) return out({ id, error: seen.prompt_not_synced.error })
    const kind = ['permission_write', 'permission_read', 'permission_execute', 'questionnaire'].find(k => text.includes(k))
    if (!kind) {
      say(`用的是 ${model.currentValue} 接回=${loaded} 強度=${opened.configOptions.includes(effort) ? effort.currentValue : '無'}`)
      out({ method: 'session/update', params: { ...seen.usage_update.params, sessionId: opened.sessionId } })
      return out({ id, result: { stopReason: 'end_turn' } })
    }
    waiting = { prompt: id, kind }
    return out({ id: `ask-${id}`, method: 'session/request_permission', params: { ...seen[kind].params, sessionId: opened.sessionId } })
  }
  if (id != null) out({ id, error: { code: -32601, message: 'Method not found' } })
})
