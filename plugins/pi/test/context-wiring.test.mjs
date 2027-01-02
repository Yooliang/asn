import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as nodeModule from 'node:module'

const [major, minor] = process.versions.node.split('.').map(Number)
assert.ok((major > 22 || (major === 22 && minor >= 18)) && typeof nodeModule.registerHooks === 'function', `這支測試要 Node 22.18 以上（直接載入 TypeScript），現在是 ${process.versions.node}`)

nodeModule.registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: () => () => ({}) })', shortCircuit: true }
    return next(spec, ctx)
  },
})

const { default: extension } = await import('../index.ts')
const SID = '11111111-1111-4111-8111-111111111111'

async function start(t, getContextUsage, getEntries = () => [], getHeader = () => ({ type: 'session', id: SID, timestamp: '2026-12-18T00:00:00.000Z' }), more = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-ctx-'))
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  const handlers = new Map()
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    registerTool: () => {},
    getSessionName: () => undefined,
    ...more.pi,
  }
  const ctx = {
    mode: 'tui',
    cwd: home,
    hasUI: false,
    isIdle: () => true,
    model: { id: 'claude-x', provider: 'anthropic' },
    sessionManager: { getSessionId: () => SID, getEntries, getHeader },
    modelRegistry: { getAvailable: () => more.models ?? [], getAll: () => more.models ?? [], ...more.registry },
    ...(getContextUsage ? { getContextUsage } : {}),
  }
  const fire = async (name) => {
    for (const fn of handlers.get(name) ?? []) await fn({}, ctx)
  }
  let stopped = false
  t.after(async () => {
    if (!stopped) await fire('session_shutdown')
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(home, { recursive: true, force: true })
  })
  extension(pi)
  await fire('session_start')
  const file = path.join(home, '.asn', 'pi-windows', `${SID}.json`)
  return {
    home,
    read: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    fire,
    stop: async () => {
      stopped = true
      await fire('session_shutdown')
      assert.equal(fs.existsSync(file), false, '關掉後登記檔要移除')
    },
  }
}

test('#2760 pi 開場就把 getContextUsage 的用量寫進登記檔的 contextUsed／contextLimit', async (t) => {
  const s = await start(t, () => ({ tokens: 120000, contextWindow: 200000, percent: 60 }))
  const rec = s.read()
  assert.equal(rec.contextUsed, 120000)
  assert.equal(rec.contextLimit, 200000)
  assert.equal(rec.model, 'claude-x')
  await s.stop()
})

test('#2760 pi 每次更新登記都重新讀用量，不沿用開場那次的值；壓縮後讀不到就拿掉', async (t) => {
  let tokens = 1000
  const s = await start(t, () => ({ tokens, contextWindow: 200000, percent: tokens === null ? null : tokens / 2000 }))
  assert.equal(s.read().contextUsed, 1000)
  tokens = 50000
  await s.fire('agent_start')
  assert.equal(s.read().contextUsed, 50000)
  assert.equal(s.read().state, 'busy')
  tokens = 90000
  await s.fire('agent_settled')
  assert.equal(s.read().contextUsed, 90000)
  tokens = null
  await s.fire('agent_start')
  assert.equal(s.read().contextUsed, undefined, '壓縮後還沒有新用量時不留舊值')
  assert.equal(s.read().contextLimit, undefined)
  await s.stop()
})

test('#2760 pi 讀用量丟錯、沒有這個方法或壓縮後還沒有數字：照樣登記，只是不寫用量', async (t) => {
  const cases = {
    丟錯: () => { throw new Error('boom') },
    沒有這個方法: undefined,
    回空: () => undefined,
    壓縮後: () => ({ tokens: null, contextWindow: 200000, percent: null }),
  }
  for (const [label, getContextUsage] of Object.entries(cases)) {
    await t.test(label, async (t2) => {
      const s = await start(t2, getContextUsage)
      const rec = s.read()
      assert.equal(rec.sessionId, SID)
      assert.equal(rec.contextUsed, undefined)
      assert.equal(rec.contextLimit, undefined)
      await s.stop()
    })
  }
})

const reply = (input, output, cacheRead, cacheWrite) => ({ type: 'message', message: { role: 'assistant', usage: { input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite, cost: { total: 0 } } } })

test('#2760 pi 每次更新登記都把對話裡的累積用量寫進 usageTotal；讀對話丟錯就不寫，照樣登記；分支出來的只算分支之後', async (t) => {
  let entries = [reply(100, 20, 1000, 50)]
  let header = { type: 'session', id: SID, timestamp: '2026-12-18T00:00:00.000Z' }
  const s = await start(t, undefined, () => {
    if (entries === 'boom') throw new Error('boom')
    return entries
  }, () => header)
  assert.deepEqual(s.read().usageTotal, { input: 100, output: 20, cacheRead: 1000, cacheWrite: 50 })
  entries = [...entries, { type: 'message', message: { role: 'user' } }, reply(5, 7, 2000, 0)]
  await s.fire('agent_settled')
  assert.deepEqual(s.read().usageTotal, { input: 105, output: 27, cacheRead: 3000, cacheWrite: 50 })
  entries = 'boom'
  await s.fire('agent_start')
  assert.equal(s.read().sessionId, SID)
  assert.equal(s.read().usageTotal, undefined, '讀不到就拿掉，不留舊值')
  header = { type: 'session', id: SID, timestamp: '2026-12-18T10:00:00.000Z', parentSession: '/s/parent.jsonl' }
  entries = [{ ...reply(100, 20, 1000, 50), timestamp: '2026-12-18T09:00:00.000Z' }, { ...reply(1, 2, 3, 4), timestamp: '2026-12-18T10:01:00.000Z' }]
  await s.fire('agent_settled')
  assert.deepEqual(s.read().usageTotal, { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }, '分支出來的對話：帶對話開頭去分新舊，只算分支之後的')
  await s.stop()
})

test('#6999 收到換型號加思考強度的請求：先換型號再換檔，結果寫實際的檔位，登記檔跟著更新；自己在 pi 裡換檔也馬上更新', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let level = 'medium'
  const calls = []
  const s = await start(t, undefined, undefined, undefined, {
    models: [{ provider: 'openai', id: 'gpt-6' }],
    pi: {
      setModel: async m => { calls.push(m.id); level = 'medium'; return true },
      setThinkingLevel: l => { calls.push(l); level = 'low' },
      getThinkingLevel: () => level,
    },
  })
  assert.equal(s.read().thinking, 'medium')
  const dir = path.join(s.home, '.asn', 'pi-control', SID)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'm1.json'), JSON.stringify({ v: 1, id: 'm1', op: 'set_model', provider: 'openai', model: 'gpt-6', thinking: 'high', at: 1 }))
  t.mock.timers.tick(2000)
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
  const result = JSON.parse(fs.readFileSync(path.join(dir, 'm1.result.json'), 'utf8'))
  assert.deepEqual([result.ok, result.model, result.provider, result.thinking], [true, 'gpt-6', 'openai', 'low'])
  assert.deepEqual(calls, ['gpt-6', 'high'])
  assert.equal(s.read().thinking, 'low')
  level = 'max'
  await s.fire('thinking_level_select')
  assert.equal(s.read().thinking, 'max')
  await s.stop()
})

test('#1918 登記檔寫現在這個型號用的是訂閱還是金鑰，問的是 pi 自己；問不到、問的時候出錯就不寫', async (t) => {
  const asked = []
  const told = async (isUsingOAuth) => {
    const s = await start(t, undefined, undefined, undefined, { registry: { isUsingOAuth } })
    const rec = s.read()
    await s.stop()
    return rec.login
  }
  assert.equal(await told((m) => asked.push(m.provider) > 0), 'plan')
  assert.equal(await told(() => false), 'key')
  assert.deepEqual(asked, ['anthropic'])
  for (const odd of [undefined, () => 'yes', () => { throw new Error('x') }]) assert.equal(await told(odd), undefined)
})
