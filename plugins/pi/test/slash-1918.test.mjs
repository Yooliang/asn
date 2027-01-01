import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import * as nodeModule from 'node:module'
import { tmpDir } from '../../../app/test/helpers/tmp-dir.mjs'
import { COMPACT_LOOK_MS, parseRequest } from '../control.mjs'

nodeModule.registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: () => () => ({}) })', shortCircuit: true }
    return next(spec, ctx)
  },
})

const { default: extension } = await import('../index.ts')
const SID = '33333333-3333-4333-8333-333333333333'

async function open(t, { idle = true, commands = [] } = {}) {
  const home = tmpDir('pi-slash-')
  t.mock.timers.enable({ apis: ['setInterval'] })
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  Object.assign(process.env, { HOME: home, USERPROFILE: home })
  const handlers = new Map()
  const seen = { idle, compacted: [], typed: [], notes: [] }
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    registerTool: () => {},
    getSessionName: () => undefined,
    getCommands: () => { if (seen.broken) throw new Error('讀不到'); return commands },
    sendUserMessage: (text, options) => { seen.typed.push([text, options]); seen.idle = false },
  }
  const ctx = {
    mode: 'tui', cwd: home, hasUI: true,
    ui: { notify: text => seen.notes.push(text), setStatus: () => {} },
    isIdle: () => seen.idle,
    compact: options => seen.compacted.push(options),
    model: { id: 'MiniMax-M3.1', provider: 'minimax' },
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
  const look = async id => {
    t.mock.timers.tick(2000)
    await new Promise(resolve => setImmediate(resolve))
    const f = path.join(dir, `${id}.result.json`)
    if (!fs.existsSync(f)) return null
    const { ok, did, error } = JSON.parse(fs.readFileSync(f, 'utf8'))
    return { ok, ...(did ? { did } : {}), ...(error ? { error } : {}) }
  }
  const put = (id, req) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ v: 1, id, at: Date.now(), op: 'run_command', ...req }))
  return { seen, look, put, ask: (id, req) => { put(id, req); return look(id) } }
}

test('#1918 對 pi 打「/」：壓縮用 pi 自己的；裝了的技能、範本真的執行；其他的不送給模型', async t => {
  const s = await open(t, { commands: [{ name: 'skill:review' }, { name: 'fix' }] })
  assert.equal(await s.ask('c1', { command: 'compact', args: '只留重點' }), null)
  assert.equal(s.seen.compacted[0].customInstructions, '只留重點')
  await new Promise(resolve => setTimeout(resolve, COMPACT_LOOK_MS + 100))
  assert.deepEqual(await s.look('c1'), { ok: true, did: 'compacting' })
  s.put('c0', { command: 'compact' })
  await s.look('c0')
  s.seen.compacted[1].onError(new Error('太短'))
  assert.deepEqual(await s.look('c0'), { ok: false, error: 'not_compacted' })
  s.put('c9', { command: 'compact' })
  await s.look('c9')
  s.seen.compacted[2].onComplete({})
  assert.deepEqual(await s.look('c9'), { ok: true, did: 'compacting' })
  assert.deepEqual(s.seen.notes, ['壓縮沒有成功：太短'])
  assert.deepEqual(await s.ask('c2', { command: 'settings' }), { ok: false, error: 'terminal_only' })
  assert.deepEqual(s.seen.typed, [])
  assert.deepEqual(await s.ask('c3', { command: 'skill:review', args: 'src/a.ts' }), { ok: true, did: 'sent' })
  assert.deepEqual(s.seen.typed, [['/skill:review src/a.ts', { expandPromptTemplates: true }]])
})

test('#1918 對 pi 打「/」：忙的時候排著，閒下來一次做一個', async t => {
  const s = await open(t, { idle: false, commands: [{ name: 'fix' }, { name: 'tidy' }] })
  s.put('c1', { command: 'fix', at: Date.now() })
  s.put('c2', { command: 'tidy', at: Date.now() + 1 })
  assert.equal(await s.look('c1'), null)
  s.seen.idle = true
  assert.deepEqual(await s.look('c1'), { ok: true, did: 'sent' })
  assert.equal(await s.look('c2'), null)
  s.seen.idle = true
  assert.deepEqual(await s.look('c2'), { ok: true, did: 'sent' })
  assert.deepEqual(s.seen.typed.map(x => x[0]), ['/fix', '/tidy'])
})

test('#1918 對 pi 打「/」：上一次排著沒做的，重開後不補做；執行出錯照實回', async t => {
  const s = await open(t, { commands: [{ name: 'fix' }] })
  assert.equal(await s.ask('old', { command: 'fix', at: Date.now() - 3 * 86_400_000 }), null)
  assert.deepEqual(s.seen.typed, [])
  s.seen.broken = true
  assert.deepEqual(await s.ask('bad', { command: 'fix' }), { ok: false, error: 'failed' })
})

test('#1918 不合格的指令請求不收', () => {
  const file = path.join(tmpDir('pi-slash-'), 'x.json')
  for (const bad of [{ command: 'a b' }, { command: '' }, {}, { command: 'x', args: 3 }, { command: 'x', args: '字'.repeat(2001) }]) {
    fs.writeFileSync(file, JSON.stringify({ v: 1, id: 'x', op: 'run_command', ...bad }))
    assert.equal(parseRequest(file, 'x'), null, JSON.stringify(bad).slice(0, 40))
  }
})
