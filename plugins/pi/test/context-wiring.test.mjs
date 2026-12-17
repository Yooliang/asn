import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: () => () => ({}) })', shortCircuit: true }
    return next(spec, ctx)
  },
})

const { default: extension } = await import('../index.ts')
const SID = '11111111-1111-4111-8111-111111111111'

async function start(getContextUsage) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-ctx-'))
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  const handlers = new Map()
  const pi = {
    on: (name, fn) => handlers.set(name, fn),
    registerTool: () => {},
    getSessionName: () => undefined,
  }
  try {
    extension(pi)
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
  const ctx = {
    mode: 'tui',
    cwd: home,
    hasUI: false,
    isIdle: () => true,
    model: { id: 'claude-x', provider: 'anthropic' },
    sessionManager: { getSessionId: () => SID, getEntries: () => [] },
    modelRegistry: { getAvailable: () => [], getAll: () => [] },
    ...(getContextUsage ? { getContextUsage } : {}),
  }
  await handlers.get('session_start')({}, ctx)
  const file = path.join(home, '.asn', 'pi-windows', `${SID}.json`)
  return {
    read: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    fire: (name) => handlers.get(name)({}, ctx),
    stop: async () => {
      await handlers.get('session_shutdown')({}, ctx)
      assert.equal(fs.existsSync(file), false, '關掉後登記檔要移除')
    },
  }
}

test('#2760 pi 開場就把 getContextUsage 的用量寫進登記檔的 contextUsed／contextLimit', async () => {
  const s = await start(() => ({ tokens: 120000, contextWindow: 200000, percent: 60 }))
  const rec = s.read()
  assert.equal(rec.contextUsed, 120000)
  assert.equal(rec.contextLimit, 200000)
  assert.equal(rec.model, 'claude-x')
  await s.stop()
})

test('#2760 pi 每次更新登記都重新讀用量，不沿用開場那次的值', async () => {
  let tokens = 1000
  const s = await start(() => ({ tokens, contextWindow: 200000 }))
  assert.equal(s.read().contextUsed, 1000)
  tokens = 50000
  await s.fire('agent_start')
  assert.equal(s.read().contextUsed, 50000)
  assert.equal(s.read().state, 'busy')
  tokens = 90000
  await s.fire('agent_settled')
  assert.equal(s.read().contextUsed, 90000)
  await s.stop()
})

test('#2760 pi 讀用量丟錯或沒有這個方法：照樣登記，只是不寫用量', async () => {
  for (const getContextUsage of [() => { throw new Error('boom') }, undefined, () => undefined]) {
    const s = await start(getContextUsage)
    const rec = s.read()
    assert.equal(rec.sessionId, SID)
    assert.equal(rec.contextUsed, undefined)
    assert.equal(rec.contextLimit, undefined)
    await s.stop()
  }
})
