import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import * as nodeModule from 'node:module'
import { tmpDir } from '../../../app/test/helpers/tmp-dir.mjs'

nodeModule.registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: () => () => ({}) })', shortCircuit: true }
    return next(spec, ctx)
  },
})

const { default: extension } = await import('../index.ts')
const SID = '33333333-3333-7333-8333-333333333333'
const MODELS = [{ provider: 'anthropic', id: 'claude-sonnet-5' }, { provider: 'openrouter', id: 'anthropic/claude-sonnet-5' }]

test('#6635 整支擴充跑一次：收到兩層斜線的請求，pi 換到 OpenRouter 那一個，登記檔也跟著換', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const home = tmpDir('pi-slash-wiring-')
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  Object.assign(process.env, { HOME: home, USERPROFILE: home })
  const handlers = new Map()
  const ctx = {
    mode: 'tui', cwd: home, hasUI: false, isIdle: () => true, model: MODELS[0],
    sessionManager: { getSessionId: () => SID, getEntries: () => [], getHeader: () => ({ type: 'session', id: SID }) },
    modelRegistry: { getAvailable: () => MODELS, getAll: () => MODELS },
  }
  extension({
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    registerTool: () => {},
    getSessionName: () => undefined,
    setModel: async model => { ctx.model = model; return true },
  })
  const fire = async name => { for (const fn of handlers.get(name) ?? []) await fn({}, ctx) }
  await fire('session_start')
  t.after(async () => {
    await fire('session_shutdown')
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  })
  const dir = path.join(home, '.asn', 'pi-control', SID)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'm1.json'), JSON.stringify({ v: 1, id: 'm1', op: 'set_model', provider: 'openrouter', model: 'anthropic/claude-sonnet-5', at: 1 }))
  t.mock.timers.tick(2000)
  await new Promise(done => setImmediate(done))
  const { ok, provider, model } = JSON.parse(fs.readFileSync(path.join(dir, 'm1.result.json'), 'utf8'))
  assert.deepEqual({ ok, provider, model }, { ok: true, provider: 'openrouter', model: 'anthropic/claude-sonnet-5' })
  const window = JSON.parse(fs.readFileSync(path.join(home, '.asn', 'pi-windows', `${SID}.json`), 'utf8'))
  assert.deepEqual([window.provider, window.model], ['openrouter', 'anthropic/claude-sonnet-5'])
})
