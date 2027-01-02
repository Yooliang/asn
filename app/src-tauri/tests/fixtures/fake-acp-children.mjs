import fs from 'node:fs'
import readline from 'node:readline'

const load = name => JSON.parse(fs.readFileSync(new URL(`./mcode-acp/${name}.json`, import.meta.url), 'utf8'))
const real = load('delegation-0.9.2')
const sid = real.snapshots[1].snapshot.rootSessionId
const out = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
const update = u => out({ method: 'session/update', params: { sessionId: sid, update: u } })
const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const one = status => {
  const members = real.snapshots[1].snapshot.members.map(m => ({ ...m, status }))
  const gone = job.broken ? [{ ...members[0], sessionId: 'mvs_gone' }] : []
  return { snapshot: { ...real.snapshots[1].snapshot, members: [...gone, ...members] } }
}
const child = real.snapshots[1].snapshot.members[0].sessionId
let told = real.snapshots[0]
let job = null

const steps = {
  'mcode/session/delegation/get': () => (job ? one(job.on ? 'running' : 'stopped') : told),
  'mcode/session/delegation/transcript': ({ targetSessionId }) => {
    if (!job.stuck) job.words++
    if (job.words > 5) setImmediate(finish)
    return { targetSessionId, updates: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `做到 ${job.words}` } }], hasMore: true }
  },
  'mcode/session/delegation/stop': () => {
    job.on = job.stubborn
    const receipt = { schemaVersion: 1, rootSessionId: sid, rootStopped: true, stoppedSessionIds: [], activeSessionIds: [], failedSessionIds: [] }
    return { receipt: { ...receipt, [job.stubborn ? 'failedSessionIds' : 'stoppedSessionIds']: [child] } }
  },
  initialize: () => load('0.9.2').initialize.result,
  'session/new': () => ({ sessionId: sid }),
}

function finish() {
  if (!job.on) return
  job.on = false
  say('子代理做完了')
  out({ id: job.prompt, result: { stopReason: 'end_turn' } })
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (params?.targetSessionId === 'mvs_gone') return out({ id, error: { code: -32602, message: 'Invalid params: targetSessionId mvs_gone is not a delegated agent of root Session.' } })
  if (method === 'mcode/session/delegation/get' && job?.slow) return
  if (steps[method]) return out({ id, result: steps[method](params) })
  if (method === 'session/cancel') return job?.prompt && out({ id: job.prompt, result: { stopReason: 'cancelled' } })
  if (method !== 'session/prompt') return id != null && out({ id, error: { code: -32601, message: 'Method not found' } })
  const text = params.prompt.map(p => p.text).join('')
  if (text.includes('做很久')) {
    job = { on: true, words: 1, prompt: id, stuck: text.includes('不出聲'), broken: text.includes('一個讀不到'), stubborn: text.includes('停不掉'), slow: text.includes('還沒查到') }
    update(real.steps.find(s => s.rawOutput))
    return
  }
  const gate = /開兩個 (\S+)/.exec(text)[1]
  const next = i => {
    if (i === real.steps.length) {
      say('兩個都做完了')
      return out({ id, result: real.prompt })
    }
    told = real.snapshots[i]
    update(real.steps[i])
    const wait = () => (fs.existsSync(`${gate}${i}`) ? next(i + 1) : setTimeout(wait, 10))
    wait()
  }
  next(0)
})
