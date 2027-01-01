import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import * as nodeModule from 'node:module'
import { tmpDir } from '../../../app/test/helpers/tmp-dir.mjs'
import { ABORT_FRESH_MS } from '../control.mjs'

nodeModule.registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: () => () => ({}) })', shortCircuit: true }
    return next(spec, ctx)
  },
})

const { default: extension } = await import('../index.ts')
const SID = '33333333-3333-4333-8333-333333333333'

async function open(t) {
  const home = tmpDir('pi-stop-')
  t.mock.timers.enable({ apis: ['setInterval'] })
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  Object.assign(process.env, { HOME: home, USERPROFILE: home })
  const handlers = new Map()
  const seen = { idle: true, aborted: 0, renamed: [] }
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    registerTool: () => {},
    getSessionName: () => undefined,
    setSessionName: name => seen.renamed.push(name),
    appendEntry: () => {},
    sendMessage: () => { seen.idle = false },
  }
  const ctx = {
    mode: 'tui', cwd: home, hasUI: false,
    isIdle: () => seen.idle,
    abort: () => { if (seen.broken) throw new Error('已經收掉了'); seen.aborted++ },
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
  const dir = path.join(home, '.asn', 'pi-control', SID)
  fs.mkdirSync(dir, { recursive: true })
  const answer = id => {
    const f = path.join(dir, `${id}.result.json`)
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null
  }
  const ask = async (id, req) => {
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ v: 1, id, at: Date.now(), ...req }))
    t.mock.timers.tick(2000)
    await new Promise(resolve => setImmediate(resolve))
    return answer(id)
  }
  const work = async id => {
    const box = path.join(home, '.asn', 'pi-inbox', SID)
    fs.mkdirSync(box, { recursive: true })
    fs.writeFileSync(path.join(box, `${id}.json`), JSON.stringify({ v: 1, id, to: 'x', text: '內容', at: 1 }))
    t.mock.timers.tick(2000)
    await fire('agent_start')
  }
  const settle = async (messages = []) => {
    await fire('agent_end', { messages })
    seen.idle = true
    await fire('agent_settled')
  }
  const record = () => JSON.parse(fs.readFileSync(path.join(home, '.asn', 'pi-windows', `${SID}.json`), 'utf8'))
  const failed = () => record().failedMails
  return { seen, fire, ask, answer, work, settle, failed, record }
}

test('#1918 pi 忙的時候也收得到「停下這一輪」；那封信記成被停止，下一封照常做完不受影響', async t => {
  const s = await open(t)
  await s.work('m1')
  assert.equal((await s.ask('a1', { op: 'abort' })).ok, true)
  assert.equal(s.seen.aborted, 1)
  await s.settle([{ role: 'assistant', stopReason: 'aborted' }])
  assert.deepEqual(s.failed(), [{ mail: 'm1', error: 'aborted' }])
  await s.work('m2')
  await s.settle()
  assert.deepEqual(s.failed(), [{ mail: 'm1', error: 'aborted' }], '做完的那封不算失敗')
})

test('#1918 使用者自己在 pi 按 Esc 停下的，不替他回報失敗', async t => {
  const s = await open(t)
  await s.work('m1')
  await s.settle([{ role: 'assistant', stopReason: 'aborted' }])
  assert.equal(s.failed(), undefined)
})

test('#1918 沒在做事、或請求放太久才看到，都不停；忙的時候改名照舊等閒下來', async t => {
  const s = await open(t)
  assert.deepEqual((({ ok, error }) => [ok, error])(await s.ask('a1', { op: 'abort' })), [false, 'idle'])
  await s.work('m1')
  assert.equal((await s.ask('a2', { op: 'abort', at: Date.now() - ABORT_FRESH_MS - 1000 })).error, 'late')
  assert.equal(s.seen.aborted, 0)
  assert.equal(await s.ask('n1', { op: 'set_name', name: '新名' }), null)
  await s.settle()
  t.mock.timers.tick(2000)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([s.answer('n1')?.ok, s.seen.renamed], [true, ['新名']])
})

test('#1918 按下去之後那一輪剛好做完，下一封已經開始了：不停下一封，回「不用停」；重試中的同一輪照樣停得下', async t => {
  const s = await open(t)
  await s.work('m1')
  const at = Date.now() - 1
  await s.settle()
  await s.work('m2')
  assert.deepEqual((({ ok, error }) => [ok, error])(await s.ask('a1', { op: 'abort', at })), [false, 'idle'])
  assert.equal(s.seen.aborted, 0)
  const again = Date.now()
  await s.fire('agent_end', { messages: [] })
  await new Promise(resolve => setTimeout(resolve, 5))
  await s.fire('agent_start')
  assert.equal((await s.ask('a2', { op: 'abort', at: again })).ok, true)
  assert.equal(s.seen.aborted, 1)
})

test('#1918 停不下來就說沒停成，那封不算被停止；停下時剛好也出錯，算被停止', async t => {
  const s = await open(t)
  t.mock.method(console, 'error', () => {})
  await s.work('m1')
  s.seen.broken = true
  assert.equal((await s.ask('a1', { op: 'abort' })).error, 'failed')
  await s.settle()
  assert.equal(s.failed(), undefined)
  s.seen.broken = false
  await s.work('m2')
  assert.equal((await s.ask('a2', { op: 'abort' })).ok, true)
  await s.settle([{ role: 'assistant', stopReason: 'error', errorMessage: 'overloaded' }])
  assert.deepEqual(s.failed(), [{ mail: 'm2', error: 'aborted' }])
})

test('#594 這一輪出錯時寫下是哪一家壞的：看那一輪用的，不看現在選的；下一輪好了就不留', async t => {
  const s = await open(t)
  await s.work('m1')
  await s.settle([{ role: 'assistant', stopReason: 'error', provider: 'anthropic', errorMessage: 'OAuth refresh failed for anthropic' }])
  assert.deepEqual((({ provider, errorProvider }) => [provider, errorProvider])(s.record()), ['deepseek', 'anthropic'])
  await s.work('m2')
  assert.equal(s.record().errorProvider, undefined)
  await s.settle([{ role: 'assistant', stopReason: 'stop', provider: 'deepseek' }])
  assert.deepEqual((({ error, errorProvider }) => [error, errorProvider])(s.record()), [undefined, undefined])
})
