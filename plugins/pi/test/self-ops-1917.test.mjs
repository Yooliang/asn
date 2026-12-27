import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import * as nodeModule from 'node:module'
import { tmpDir } from '../../../app/test/helpers/tmp-dir.mjs'
import { compactionsOf, subagentNames } from '../inbox.mjs'
import { parseRequest } from '../control.mjs'

nodeModule.registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: () => () => ({}) })', shortCircuit: true }
    return next(spec, ctx)
  },
})

const { default: extension } = await import('../index.ts')
const SID = '33333333-3333-4333-8333-333333333333'

async function open(t, { mode = 'tui', idle = true, commands = [], entries = [] } = {}) {
  const home = tmpDir('pi-self-ops-')
  t.mock.timers.enable({ apis: ['setInterval'] })
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  Object.assign(process.env, { HOME: home, USERPROFILE: home })
  const handlers = new Map()
  const seen = { idle, aborted: 0, compacted: [], typed: [], notes: [] }
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    registerTool: () => {},
    getSessionName: () => undefined,
    getCommands: () => commands,
    sendMessage: () => { seen.idle = false },
    sendUserMessage: (text, options) => seen.typed.push([text, options]),
  }
  const ctx = {
    mode, cwd: home, hasUI: true,
    ui: { notify: text => seen.notes.push(text), setStatus: () => {} },
    isIdle: () => seen.idle,
    abort: () => { seen.aborted++ },
    compact: options => seen.compacted.push(options),
    model: { id: 'MiniMax-M3.1', provider: 'minimax' },
    sessionManager: { getSessionId: () => SID, getEntries: () => entries, getHeader: () => ({ type: 'session', id: SID }) },
    modelRegistry: { getAvailable: () => [], getAll: () => [] },
  }
  const fire = async (name, event = {}) => { for (const fn of handlers.get(name) ?? []) await fn(event, ctx) }
  extension(pi)
  await fire('session_start')
  t.after(async () => {
    await fire('session_shutdown')
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  })
  const dir = path.join(home, '.asn', 'pi-control', SID)
  fs.mkdirSync(dir, { recursive: true })
  const ask = async (id, req) => {
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ v: 1, id, at: Date.now(), ...req }))
    t.mock.timers.tick(2000)
    await new Promise(resolve => setImmediate(resolve))
    const f = path.join(dir, `${id}.result.json`)
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null
  }
  const mail = id => {
    const box = path.join(home, '.asn', 'pi-inbox', SID)
    fs.mkdirSync(box, { recursive: true })
    fs.writeFileSync(path.join(box, `${id}.json`), JSON.stringify({ v: 1, id, to: 'x', text: '內容', at: 1 }))
    t.mock.timers.tick(2000)
  }
  const record = () => JSON.parse(fs.readFileSync(path.join(home, '.asn', 'pi-windows', `${SID}.json`), 'utf8'))
  return { seen, fire, ask, mail, record }
}

const pick = ({ ok, did, error }) => ({ ok, ...(did ? { did } : {}), ...(error ? { error } : {}) })

test('叫停：忙的時候馬上停，那封信記成沒做完；閒著就說沒有在做', async t => {
  const s = await open(t)
  assert.deepEqual(pick(await s.ask('a1', { op: 'abort' })), { ok: false, error: 'idle' })
  assert.equal(s.seen.aborted, 0)
  s.mail('mail-1')
  await s.fire('agent_start')
  assert.deepEqual(pick(await s.ask('a2', { op: 'abort' })), { ok: true, did: 'aborted' })
  assert.equal(s.seen.aborted, 1)
  await s.fire('agent_end', { messages: [{ role: 'assistant', stopReason: 'aborted' }] })
  s.seen.idle = true
  await s.fire('agent_settled')
  assert.deepEqual(s.record().failedMails, [{ mail: 'mail-1', error: 'aborted' }])
  assert.equal(s.record().error, undefined)
})

test('叫停不會影響下一輪：之後自己在視窗按中斷，照舊不算在信上', async t => {
  const s = await open(t, { idle: false })
  await s.fire('agent_start')
  await s.ask('a1', { op: 'abort' })
  await s.fire('agent_settled')
  s.seen.idle = true
  s.mail('mail-2')
  await s.fire('agent_start')
  await s.fire('agent_end', { messages: [{ role: 'assistant', stopReason: 'aborted' }] })
  await s.fire('agent_settled')
  assert.equal(s.record().failedMails, undefined)
})

test('「/」指令：壓縮用 pi 自己的；裝了的技能、範本、指令真的執行；其他的不送給模型', async t => {
  const s = await open(t, { commands: [{ name: 'skill:review' }, { name: 'fix' }] })
  assert.deepEqual(pick(await s.ask('c1', { op: 'run_command', command: 'compact', args: '只留重點' })), { ok: true, did: 'compacting' })
  assert.equal(s.seen.compacted[0].customInstructions, '只留重點')
  assert.deepEqual(pick(await s.ask('c2', { op: 'run_command', command: 'skill:review', args: 'src/a.ts' })), { ok: true, did: 'sent' })
  assert.deepEqual(pick(await s.ask('c3', { op: 'run_command', command: 'fix' })), { ok: true, did: 'sent' })
  assert.deepEqual(s.seen.typed, [['/skill:review src/a.ts', { expandPromptTemplates: true }], ['/fix', { expandPromptTemplates: true }]])
  assert.deepEqual(pick(await s.ask('c4', { op: 'run_command', command: 'settings' })), { ok: false, error: 'terminal_only' })
  assert.equal(s.seen.typed.length, 2)
  s.seen.compacted[0].onError(new Error('太短'))
  assert.deepEqual(s.seen.notes, ['壓縮沒有成功：太短'])
})

test('「/」指令：忙的時候排著，閒下來才做', async t => {
  const s = await open(t, { idle: false, commands: [{ name: 'fix' }] })
  assert.equal(await s.ask('c1', { op: 'run_command', command: 'fix' }), null)
  assert.deepEqual(s.seen.typed, [])
  s.seen.idle = true
  t.mock.timers.tick(2000)
  assert.equal(s.seen.typed.length, 1)
})

test('「/」指令：忙的時候連排兩件，兩件都要做到，不能做完第一件就把後面的吃掉', async t => {
  const s = await open(t, { idle: false, commands: [{ name: 'fix' }, { name: 'more' }] })
  await s.ask('c1', { op: 'run_command', command: 'compact', at: Date.now() + 1 })
  await s.ask('c2', { op: 'run_command', command: 'fix', at: Date.now() + 2 })
  s.seen.idle = true
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(2000)
    await new Promise(setImmediate)
  }
  assert.deepEqual([s.seen.compacted.length, s.seen.typed.map(x => x[0])], [1, ['/fix']])
})

test('不合格的指令請求不收', () => {
  const file = path.join(tmpDir('pi-self-ops-'), 'x.json')
  for (const bad of [{ command: 'a b' }, { command: '' }, {}, { command: 'x', args: 3 }, { command: 'x', args: '字'.repeat(2001) }]) {
    fs.writeFileSync(file, JSON.stringify({ v: 1, id: 'x', op: 'run_command', ...bad }))
    assert.equal(parseRequest(file, 'x'), null, JSON.stringify(bad).slice(0, 40))
  }
})

test('名單：在等人回答時帶上問什麼，答完就拿掉', async t => {
  const s = await open(t, { idle: false })
  await s.fire('agent_start')
  await s.fire('ui_prompt_start', { kind: 'confirm', title: ' 危險指令\n要執行嗎？' })
  assert.deepEqual(s.record().asking, { kind: 'confirm', title: '危險指令 要執行嗎？' })
  await s.fire('ui_prompt_end')
  assert.equal(s.record().asking, undefined)
})

test('名單：忙的時候帶最近有進度的時間，有新的輸出就往後推；閒著不帶', async t => {
  const s = await open(t, { idle: false })
  const real = Date.now
  t.after(() => { Date.now = real })
  Date.now = () => 1000
  await s.fire('agent_start')
  assert.equal(s.record().progressAt, 1000)
  Date.now = () => 5000
  await s.fire('message_update')
  await s.fire('session_compact')
  assert.equal(s.record().progressAt, 5000)
  await s.fire('agent_settled')
  assert.equal(s.record().progressAt, undefined)
})

test('名單：子代理一件一件列，做完就拿掉；整輪結束不留', async t => {
  const s = await open(t, { idle: false })
  await s.fire('agent_start')
  await s.fire('tool_execution_start', { toolCallId: 't1', toolName: 'subagent', args: { tasks: [{ agent: 'scout', task: '找檔案' }, { agent: 'worker', task: '改\n程式' }] } })
  await s.fire('tool_execution_start', { toolCallId: 't2', toolName: 'bash', args: {} })
  assert.deepEqual(s.record().subagents.map(x => [x.id, x.name]), [['t1-0', 'scout：找檔案'], ['t1-1', 'worker：改 程式']])
  await s.fire('tool_execution_end', { toolCallId: 't1' })
  assert.deepEqual(s.record().subagents, [])
  await s.fire('tool_execution_start', { toolCallId: 't3', toolName: 'subagent', args: { agent: 'scout' } })
  await s.fire('agent_settled')
  assert.deepEqual(s.record().subagents, [])
  assert.deepEqual(subagentNames({}), ['subagent'])
})

test('名單：這個視窗打開後壓縮過幾次、最近一次是什麼時候；接回來的舊紀錄和分岔前的都不算', async t => {
  const start = Date.now()
  const at = n => new Date(start + n * 60_000).toISOString()
  const entries = [{ type: 'compaction', timestamp: at(1) }, { type: 'message', timestamp: at(2) }, { type: 'compaction', timestamp: at(3) }]
  const s = await open(t, { entries: [{ type: 'compaction', timestamp: at(-60) }, ...entries] })
  assert.deepEqual([s.record().compactions, s.record().lastCompactAt], [2, Date.parse(at(3))])
  assert.equal(compactionsOf(entries, { parentSession: '/p.jsonl', timestamp: at(2) }).count, 1)
})

test('上一次排著沒做的「/」指令，重開後不補做', async t => {
  const s = await open(t, { commands: [{ name: 'fix' }] })
  assert.equal(await s.ask('old', { op: 'run_command', command: 'fix', at: Date.now() - 3 * 86_400_000 }), null)
  assert.deepEqual(s.seen.typed, [])
  assert.equal(s.record().mode, undefined)
})

test('名單：不是開在視窗裡的 pi 會標出來，ASN 才不會替它換班', async t => {
  assert.equal((await open(t, { mode: 'rpc' })).record().mode, 'rpc')
})
