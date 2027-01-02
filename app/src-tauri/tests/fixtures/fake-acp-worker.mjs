// 假的 ACP agent（工作者測試用）：比 fake-acp-agent.mjs 多了「依暗號送各種權限請求」「可 session/load」「登入失敗」。
//   @@EDIT <路徑>  → session/request_permission（kind=edit，locations=[路徑]）
//   @@EXEC <指令>  → session/request_permission（kind=execute，rawInput.command）
//   @@FETCH <網址> → session/request_permission（kind=fetch）
//   @@READ <路徑>  → session/request_permission（kind=read）
//   @@MULTI        → 連續三個 execute 請求（測「這次全部允許」）
//   @@SLEEP        → 沒有任何動靜（看門狗）
//   @@NET          → 這一輪回網路斷線錯誤（連線被中斷），給「網路斷線不自動重送」的測試用
//   @@UP502        → 這一輪回上游 502＋HTML 錯誤頁（#1670：非 agy 協定碰到 5xx 不排延遲補送）
//   @@GATE <路徑>  → 等到那個檔案出現才繼續（測試建檔＝放行），之後照一般信處理
// 回覆文字列出每個請求的結果：edit:allowed / execute:denied …
// 這一則附了開頭說明時，回覆最後另附〈名=說明裡的名字〉；說明裡告知改名時再附〈改名〉
// 環境變數：FAKE_ACP_LOAD=1 宣告 loadSession；FAKE_ACP_AUTH=1 → session/new 回 Authentication required；FAKE_ACP_STATE=資料夾（存 session 與輪數）
//   FAKE_ACP_MODELS=a,b,c → session/new、session/load 回 models（可選 a,b,c，目前是第一個），收 session/set_model，回覆附「模型=目前的」
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const out = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
const stateDir = process.env.FAKE_ACP_STATE || ''
const sFile = id => path.join(stateDir, `${id}.json`)
const turnsOf = id => { try { return JSON.parse(fs.readFileSync(sFile(id), 'utf8')).turns } catch { return 0 } }
const waiters = new Map()
const holding = []
let nextReq = 500
const models = (process.env.FAKE_ACP_MODELS || '').split(',').filter(Boolean)
let curModel = models[0] || ''
const modelLimits = Object.fromEntries((process.env.FAKE_ACP_MODEL_LIMITS || '').split(',').filter(Boolean).map(x => { const [id, n] = x.split('='); return [id, Number(n)] }))
const efforts = Object.fromEntries((process.env.FAKE_ACP_EFFORTS || '').split(',').filter(Boolean).map(x => x.split('=')).map(([m, l]) => [m, l.split('/')]))
const effortId = process.env.FAKE_ACP_EFFORT_ID || 'reasoning_effort'
let curEffort = efforts[curModel]?.at(-1) ?? ''
const configOptions = () => efforts[curModel] ? [{ id: effortId, name: 'Reasoning Effort', category: 'thought_level', type: 'select', currentValue: curEffort, options: efforts[curModel].map(v => ({ value: v, name: v })) }] : []
const modelMeta = id => ({ ...(id in modelLimits ? { totalContextTokens: modelLimits[id] } : {}), ...(efforts[id] ? { reasoningEfforts: efforts[id].map(v => ({ id: v, value: v })) } : {}) })
const modelsField = () => models.length ? { models: { availableModels: models.map(id => ({ modelId: id, name: id.toUpperCase(), ...(id in modelLimits || efforts[id] ? { _meta: modelMeta(id) } : {}) })), currentModelId: curModel }, ...(process.env.FAKE_ACP_EFFORTS ? { configOptions: configOptions() } : {}) } : {}
const metaUsed = Number(process.env.FAKE_ACP_META_USAGE)

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
  const m = JSON.parse(line)
  if (m.method == null && waiters.has(m.id)) { waiters.get(m.id)(m.result); waiters.delete(m.id); return }
  if (m.method === 'initialize') {
    return out({ id: m.id, result: { protocolVersion: 1, agentInfo: { name: 'fake-acp-worker', version: '0' }, agentCapabilities: { loadSession: process.env.FAKE_ACP_LOAD === '1' }, authMethods: [{ id: 'oauth', name: 'Google' }] } })
  }
  if (m.method === 'authenticate') return out({ id: m.id, result: {} })
  if (m.method === 'session/new') {
    if (process.env.FAKE_ACP_AUTH) return out({ id: m.id, error: { code: -32000, message: process.env.FAKE_ACP_AUTH === '1' ? 'Authentication required' : `Authentication required ${process.env.FAKE_ACP_AUTH}` } })
    const id = `sess-${Math.random().toString(16).slice(2, 8)}`
    if (stateDir) fs.writeFileSync(sFile(id), JSON.stringify({ turns: 0 }))
    return out({ id: m.id, result: { sessionId: id, ...modelsField() } })
  }
  if (m.method === 'session/load') {
    if (!stateDir || !fs.existsSync(sFile(m.params.sessionId))) return out({ id: m.id, error: { code: -32602, message: 'session not found' } })
    out({ id: m.id, result: { ...modelsField() } })
    if (fs.readFileSync(sFile(m.params.sessionId), 'utf8').includes('quit')) process.exit(0)
    return
  }
  if (m.method === 'session/set_model') {
    if (!models.includes(m.params.modelId)) return out({ id: m.id, error: { code: -32602, message: `unknown model ${m.params.modelId}` } })
    curModel = m.params.modelId
    if (process.env.FAKE_ACP_EFFORTS) {
      if (!efforts[curModel]?.includes(curEffort)) curEffort = efforts[curModel]?.at(-1) ?? ''
      if (process.env.FAKE_ACP_EFFORT_QUIET !== '1') out({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'config_option_update', configOptions: configOptions() } } })
    }
    return out({ id: m.id, result: {} })
  }
  if (m.method === 'session/set_config_option') {
    if (process.env.FAKE_ACP_EFFORT_STUCK === 'refuse' || m.params.configId !== effortId || !efforts[curModel]?.includes(m.params.value)) return out({ id: m.id, error: { code: -32602, message: 'Invalid params', data: 'unknown reasoning_effort value' } })
    if (process.env.FAKE_ACP_EFFORT_STUCK !== '1') curEffort = m.params.value
    return out({ id: m.id, result: { configOptions: configOptions() } })
  }
  if (m.method === 'session/cancel') { for (const stop of holding.splice(0)) stop(); return }
  if (m.method === 'session/prompt') { void prompt(m); return }
  if (m.id != null) out({ id: m.id, error: { code: -32601, message: 'unknown' } })
})

const ask = (sessionId, toolCall) => new Promise(resolve => {
  const id = nextReq++
  waiters.set(id, resolve)
  out({ id, method: 'session/request_permission', params: { sessionId, toolCall, options: [
    { optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Always', kind: 'allow_always' },
    { optionId: 'no', name: 'Reject', kind: 'reject_once' }] } })
})

let planning = false
const say = (sessionId, promptId, text) => out({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, _meta: { promptId } } })
const running = (sessionId, runningPromptId, runningText = '') => out({ method: '_x.ai/queue/changed', params: { sessionId, entries: [], runningPromptId, runningText } })
const backgrounded = (sessionId, task) => {
  out({ method: '_x.ai/task_backgrounded', params: { sessionId, update: { sessionUpdate: 'task_backgrounded', task_id: task } } })
  out({ method: '_x.ai/session_notification', params: { sessionId, update: { sessionUpdate: 'background_tasks', tasks: [{ task_id: task, description: `做${task}`, kind: 'bash', status: 'running' }] } } })
}
const completed = (sessionId, task, will_wake) => out({ method: '_x.ai/task_completed', params: { sessionId, update: { sessionUpdate: 'task_completed', task_snapshot: { task_id: task }, will_wake } } })
async function background(sessionId, task, file) {
  backgrounded(sessionId, task)
  while (!fs.existsSync(file)) await new Promise(r => setTimeout(r, 20))
  if (fs.readFileSync(file, 'utf8') === 'crash') process.exit(1)
  completed(sessionId, task, true)
  finished(sessionId, task)
}
const timer = (sessionId, kind, name, more = {}) => out({ method: `_x.ai/scheduled_task_${kind}`, params: { sessionId, update: { sessionUpdate: `scheduled_task_${kind}`, task_id: `定時-${name}`, ...more } } })
const turnUsage = () => process.env.FAKE_ACP_TURN_USAGE ? { usage: JSON.parse(process.env.FAKE_ACP_TURN_USAGE) } : {}
const ended = (sessionId, prompt_id) => out({ method: '_x.ai/session_notification', params: { sessionId, update: { sessionUpdate: 'turn_completed', prompt_id, ...turnUsage() } } })
function finished(sessionId, task) {
  const own = `task-completed-${task}`
  running(sessionId, own)
  say(sessionId, own, `${task}的`)
  say(sessionId, own, '結果')
  ended(sessionId, own)
}
const askPlan = (sessionId, planContent) => new Promise(resolve => {
  const id = nextReq++
  waiters.set(id, resolve)
  out({ id, method: '_x.ai/exit_plan_mode', params: { sessionId, toolCallId: `p${id}`, planContent } })
})

const introOf = text => {
  const who = /背景工作者「([^」]+)」/.exec(text)
  return who ? ` 〈名=${who[1]}〉${text.includes('名字改成了') ? '〈改名〉' : ''}` : ''
}

async function prompt(m) {
  const sid = m.params.sessionId
  const text = m.params.prompt.map(p => p.text).join('')
  const whole = text.includes('\n---\n') ? text.slice(text.indexOf('\n---\n') + 5) : text
  const body = /^\[ASN_BODY\]\n([\s\S]*?)\n\[ASN_BODY_END\]/m.exec(whole)?.[1] ?? whole
  const results = []
  const req = async (kind, extra) => {
    const r = await ask(sid, { toolCallId: `t${nextReq}`, kind, title: `${kind} request`, ...extra })
    results.push(`${kind}:${r?.outcome?.optionId === 'yes' ? 'allowed' : 'denied'}`)
  }
  let t
  if (/@@SLEEP/.test(body)) return
  if (/@@HOLD/.test(body)) {
    await new Promise(r => holding.push(r))
    return out({ id: m.id, result: { stopReason: 'cancelled' } })
  }
  const promptId = `own-${m.id}`
  const t0 = /@@(BG|LATE)\s/.test(body)
  if ((t = /@@TIMER\s+(\S+)/.exec(body))) {
    out({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: `s${m.id}`, kind: 'other', rawInput: { variant: 'SchedulerCreate' } } } })
    timer(sid, 'created', t[1])
  }
  if ((t = /@@UNTIMER\s+(\S+)/.exec(body))) timer(sid, 'deleted', t[1])
  if ((t = /@@FIRE\s+(\S+)/.exec(body))) {
    timer(sid, 'fired', t[1], { subagent_id: t[1] })
    finished(sid, t[1])
  }
  for (const [, task, file] of body.matchAll(/@@BG\s+([^\s=]+)=(\S+)/g)) {
    running(sid, promptId)
    void background(sid, task, file)
  }
  if ((t = /@@WAITED\s+(\S+)/.exec(body)) && !/@@AUTH_ONCE/.test(body)) {
    backgrounded(sid, t[1])
    completed(sid, t[1], false)
  }
  if ((t = /@@TOOK\s+(\S+)/.exec(body))) {
    backgrounded(sid, t[1])
    completed(sid, t[1], true)
  }
  if ((t = /@@DONE\s+(\S+)/.exec(body))) completed(sid, t[1], true)
  if (/@@CRASH/.test(body)) return process.stdout.write('', () => process.exit(1))
  if ((t = /@@AUTH_ONCE\s+(\S+)(?:\s+([^\s=@]+)=(\S+))?/.exec(body)) && !fs.existsSync(t[1])) {
    fs.writeFileSync(t[1], '')
    const waited = /@@WAITED\s+(\S+)/.exec(body)?.[1]
    if (waited) {
      backgrounded(sid, waited)
      completed(sid, waited, false)
    }
    if (t[2]) void background(sid, t[2], t[3])
    return out({ id: m.id, error: { code: -32603, message: '401 Unauthorized' } })
  }
  if (/@@ECHO_ALL/.test(body)) {
    out({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
    return out({ id: m.id, result: { stopReason: 'end_turn' } })
  }
  if (/@@MUTE/.test(body)) return out({ id: m.id, result: { stopReason: 'end_turn' } })
  if (/@@GROK_(BLIP|LOST)/.test(body)) {
    const blip = /@@GROK_BLIP/.test(body) ? '\n\nAuthentication is temporarily unavailable (often a network blip right after wake). Your session is still signed in and will recover automatically — retry in a few seconds; no need to run /login.' : ''
    return out({ id: m.id, error: { code: -32603, message: 'Internal error', data: { message: `Unauthorized (401) from https://example.test/v1/chat/completions: Unauthorized\n\n  Model:     grok-4.6\n  Auth:      Oidc\n  Version:   1.0.122\n  Available: (none)${blip}`, http_status: 401 } } })
  }
  if (/@@UP502/.test(body)) return out({ id: m.id, error: { code: -32603, message: 'API error (attempt 1): request failed (code 502): HTML response' } })
  if ((t = /@@ERR\s+(.+)/.exec(body))) {
    if (process.env.FAKE_ACP_TURN_TOLD === '1') ended(sid, promptId)
    return out({ id: m.id, error: { code: -32603, message: t[1] } })
  }
  if (/@@NET/.test(body)) return out({ id: m.id, error: { code: -32603, message: 'request failed: Post "https://example.googleapis.com/v1:stream": read tcp 192.168.0.101:5->1.2.3.4:443: wsarecv: A connection attempt failed' } })
  if ((t = /@@STEPS\s+(\[.*\])/.exec(body))) {
    for (const { gate: until, from, ...update } of JSON.parse(t[1])) {
      while (until && !fs.existsSync(until)) await new Promise(r => setTimeout(r, 20))
      if (!until) out({ method: 'session/update', params: { sessionId: from ?? sid, update } })
    }
  }
  if ((t = /@@GATE\s+(\S+)/.exec(body))) while (!fs.existsSync(t[1])) await new Promise(r => setTimeout(r, 20))
  for (const p of body.matchAll(/@@PLAN(?:[ \t]+(.+))?/g)) {
    planning = true
    const { outcome } = (await askPlan(sid, p[1] ?? null)) ?? {}
    planning = !['approved', 'abandoned'].includes(outcome)
    if (planning) return out({ id: m.id, result: { stopReason: 'cancelled' } })
    results.push(`plan:${outcome}`)
  }
  if (planning && /@@EDIT/.test(body)) results.push('edit:plan-mode')
  else if ((t = /@@EDIT\s+(\S+)/.exec(body))) await req('edit', { locations: [{ path: t[1] }] })
  if ((t = /@@READ\s+(\S+)/.exec(body))) await req('read', { locations: [{ path: t[1] }] })
  if ((t = /@@EXEC\s+(.+)/.exec(body))) await req('execute', { rawInput: { command: t[1].trim() } })
  if ((t = /@@FETCH\s+(\S+)/.exec(body))) await req('fetch', { rawInput: { url: t[1] } })
  if (/@@MULTI/.test(body)) for (const c of ['a', 'b', 'c']) await req('execute', { rawInput: { command: `cmd-${c}` } })
  if (/@@STOP/.test(body)) {
    out({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '先看一下資料夾。' } } } })
    if (results.some(r => r.endsWith(':denied')) || !results.length) return out({ id: m.id, result: { stopReason: 'cancelled' } })
  }
  const n = turnsOf(sid) + 1
  if (stateDir) fs.writeFileSync(sFile(sid), JSON.stringify({ turns: n }))
  const said = /^群組：/m.test(whole) ? whole : body
  const reply = `收到：${said.replace(/^\[RELAY 來信\][^\n]*\n?/, '').replace(/^寄件人：[^\n]*\n?/, '').replace(/^【要回信】[^\n]*\n?/, '').trim().slice(0, 60)} [${[`第${n}輪`, results.join(','), text.includes('背景工作者') ? '含說明' : '', text.includes('下一任') ? '接班' : '', curModel ? `模型=${curModel}` : '', curEffort ? `強度=${curEffort}` : ''].filter(Boolean).join(' ')}]${introOf(text)}`
  const compact = kind => out({ method: '_x.ai/session_notification', params: { sessionId: sid, update: { sessionUpdate: `auto_compact_${kind}`, tokens_before: 57027, tokens_after: 9000 } } })
  if (/@@COMPACT/.test(body)) ['started', 'completed'].forEach(compact)
  if (/@@NOCOMPACT/.test(body)) ['started', 'failed'].forEach(compact)
  const usage = (/@@USED\s+(\d+,\d+)/.exec(body)?.[1] || process.env.FAKE_ACP_USAGE || '').split(',').map(Number)
  if (usage.length === 2 && usage.every(Number.isFinite)) out({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'usage_update', used: usage[0], size: usage[1] } } })
  if (/@@LATE\s/.test(body)) await new Promise(r => setTimeout(r, 600))
  if (t0) say(sid, promptId, reply)
  else out({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } })
  const told = process.env.FAKE_ACP_TURN_TOLD === '1'
  if (told) ended(sid, promptId)
  const metaNow = Number(/@@META\s+(\d+)/.exec(body)?.[1] ?? metaUsed)
  const contextUsed = process.env.FAKE_ACP_META_USAGE && Number.isFinite(metaNow) ? { totalTokens: metaNow } : {}
  out({ id: m.id, result: { stopReason: /@@CANCELLED/.test(body) ? 'cancelled' : 'end_turn', _meta: { ...(t0 || told ? { promptId } : {}), ...turnUsage(), ...contextUsed } } })
}
