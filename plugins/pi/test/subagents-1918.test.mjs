import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import * as nodeModule from 'node:module'
import { tmpDir } from '../../../app/test/helpers/tmp-dir.mjs'
import { subagentNames, windowRecord } from '../inbox.mjs'

nodeModule.registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: () => () => ({}) })', shortCircuit: true }
    return next(spec, ctx)
  },
})

const { default: extension } = await import('../index.ts')
const SID = '44444444-4444-4444-8444-444444444444'

async function open(t) {
  const home = tmpDir('pi-subagents-')
  t.mock.timers.enable({ apis: ['setInterval'] })
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  Object.assign(process.env, { HOME: home, USERPROFILE: home })
  const handlers = new Map()
  const pi = { on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]), registerTool: () => {}, getSessionName: () => undefined, setSessionName: () => {}, appendEntry: () => {}, sendMessage: () => {} }
  const ctx = {
    mode: 'tui', cwd: home, hasUI: false, isIdle: () => false, abort: () => {},
    model: { id: 'deepseek-chat', provider: 'deepseek' },
    sessionManager: { getSessionId: () => SID, getEntries: () => [], getHeader: () => ({ type: 'session', id: SID }) },
    modelRegistry: { getAvailable: () => [], getAll: () => [] },
  }
  const fire = async (name, event = {}) => { for (const fn of handlers.get(name) ?? []) await fn(event, ctx) }
  extension(pi)
  await fire('session_start')
  t.after(async () => {
    await fire('session_shutdown')
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  })
  return { fire, tasks: () => JSON.parse(fs.readFileSync(path.join(home, '.asn', 'pi-windows', `${SID}.json`), 'utf8')).subagents }
}

test('#1918 pi 的子代理一件一件列，做完就拿掉，整輪結束不留', async t => {
  const s = await open(t)
  assert.deepEqual(s.tasks(), [], '剛打開：看得到，只是沒有')
  await s.fire('agent_start')
  await s.fire('tool_execution_start', { toolCallId: 't1', toolName: 'subagent', args: { tasks: [{ agent: 'scout', task: '找檔案' }, { agent: 'worker', task: '改\n程式' }] } })
  await s.fire('tool_execution_start', { toolCallId: 't2', toolName: 'bash', args: {} })
  assert.deepEqual(s.tasks(), [{ id: 't1-0', name: 'scout：找檔案' }, { id: 't1-1', name: 'worker：改 程式' }])
  await s.fire('tool_execution_end', { toolCallId: 't2' })
  assert.equal(s.tasks().length, 2, '別的工具做完不影響')
  await s.fire('tool_execution_end', { toolCallId: 't1' })
  assert.deepEqual(s.tasks(), [])
  await s.fire('tool_execution_start', { toolCallId: 't3', toolName: 'subagent', args: { agent: 'scout' } })
  await s.fire('agent_settled')
  assert.deepEqual(s.tasks(), [], '中途停掉的也不留')
})

test('#1918 換到新的對話，上一段沒做完的子代理不帶過去', async t => {
  const s = await open(t)
  await s.fire('agent_start')
  await s.fire('tool_execution_start', { toolCallId: 't1', toolName: 'subagent', args: { agent: 'scout' } })
  assert.equal(s.tasks().length, 1)
  await s.fire('session_start')
  assert.deepEqual(s.tasks(), [])
})

test('#1918 子代理名字：接力一次只跑一步，列成一件；太長切短，最多列二十件', () => {
  assert.deepEqual(subagentNames({ chain: [{ agent: 'a', task: 'x' }, { agent: 'b' }] }), ['a：x → b'])
  assert.deepEqual(subagentNames({ tasks: [], chain: [{ agent: 'a', task: 'x' }] }), ['a：x'], '用不到的欄位填成空清單，也算沒填')
  assert.deepEqual(subagentNames({ tasks: [], chain: [], agent: 'a', task: 'x' }), ['a：x'])
  assert.deepEqual([subagentNames({}), subagentNames(undefined)], [['subagent'], ['subagent']])
  assert.equal([...subagentNames({ agent: 'a', task: '字'.repeat(200) })[0]].length, 60)
  assert.equal(subagentNames({ tasks: Array(50).fill({ agent: 'a' }) }).length, 20)
  assert.equal(windowRecord({ sessionId: SID, subagents: Array(50).fill({ id: 'x', name: 'y' }) }).subagents.length, 20)
})
