import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const seen = JSON.parse(fs.readFileSync(new URL('./acp-options/dsh-0.3.0-rc.4.json', import.meta.url), 'utf8'))
const stateDir = process.env.FAKE_ACP_STATE
const file = id => path.join(stateDir, `${id}.json`)
const read = id => JSON.parse(fs.readFileSync(file(id), 'utf8'))
const records = JSON.parse(fs.readFileSync(new URL('./acp-options/dsh-session-record-0.3.0-rc.4.json', import.meta.url), 'utf8'))
const home = process.env.HOME === stateDir ? path.join(stateDir, '.dsh') : ''
if (home) fs.appendFileSync(path.join(stateDir, 'argv.jsonl'), JSON.stringify(process.argv.slice(2)) + '\n')
const save = (id, s) => {
  fs.writeFileSync(file(id), JSON.stringify(s))
  if (!home) return
  const log = path.join(home, 'sessions', '--work--', id)
  const cache = path.join(home, 'storages', 'session_projcache', 'sessions')
  for (const d of [log, cache]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(log, 'session.v4.jsonl.zstd'), '')
  fs.writeFileSync(path.join(cache, `${id}.json`), JSON.stringify(records.asks))
}
const out = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
const clone = o => structuredClone(o)
const optionsAt = value => {
  const options = clone(seen['session/new'].result.configOptions)
  options.find(o => o.id === 'model').currentValue = value
  return options
}
const start = seen['session/new'].result.configOptions.find(o => o.id === 'model').currentValue
const offered = seen['session/new'].result.configOptions.find(o => o.id === 'model').options.flatMap(g => g.options).map(o => o.value)

readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') return out({ id, ...seen.initialize })
  if (method === 'session/new') {
    const sessionId = clone(seen['session/new'].result).sessionId.replace(/.{6}$/, () => Math.random().toString(16).slice(2, 8).padEnd(6, '0'))
    save(sessionId, { turns: 0, model: start })
    return out({ id, result: { sessionId, configOptions: optionsAt(start) } })
  }
  if (method === 'session/resume') {
    if (!fs.existsSync(file(params.sessionId))) return out({ id, error: { code: -32602, message: 'session not found' } })
    return out({ id, result: { configOptions: optionsAt(read(params.sessionId).model) } })
  }
  if (method === 'session/set_config_option') {
    if (params.configId !== 'model' || !offered.includes(params.value)) return out({ id, error: { code: -32602, message: `unknown value ${params.value}` } })
    if (params.value === process.env.FAKE_ACP_STUCK) return out({ id, result: { configOptions: optionsAt(read(params.sessionId).model) } })
    save(params.sessionId, { ...read(params.sessionId), model: params.value })
    return out({ id, result: { configOptions: clone(seen['session/set_config_option'].result.configOptions).map(o => (o.id === 'model' ? { ...o, currentValue: params.value } : o)) } })
  }
  if (method === 'session/prompt') {
    const text = params.prompt.map(p => p.text).join('')
    if (text.includes('@@NOKEY')) return out({ id, ...seen.no_key })
    const reading = /@@READ (\S+)/.exec(text)
    if (reading) {
      out({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'read', kind: 'other', status: 'in_progress', rawInput: { file_path: reading[1] } } } })
      return void setTimeout(() => answer(id, params, '讀完了'), 1500)
    }
    return answer(id, params, '')
  }
  if (id != null) out({ id, error: { code: -32601, message: `"Method not found": ${method}`, data: { method } } })
})

function answer(id, params, extra) {
  const s = read(params.sessionId)
  s.turns++
  save(params.sessionId, s)
  out({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${extra}[第${s.turns}輪 模型=${JSON.parse(s.model).at(-1)}]` } } } })
  out({ id, result: { stopReason: 'end_turn' } })
}
