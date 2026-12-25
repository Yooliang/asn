import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as nodeModule from 'node:module'

nodeModule.registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'typebox') return { url: 'data:text/javascript,export const Type = new Proxy({}, { get: () => () => ({}) })', shortCircuit: true }
    return next(spec, ctx)
  },
})

const { default: extension } = await import('../index.ts')
const SID = '22222222-2222-4222-8222-222222222222'
const POLL_MS = 2000

async function open(t, home) {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  const handlers = new Map()
  const now = { idle: true, sent: [], notes: [] }
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    registerTool: () => {},
    getSessionName: () => undefined,
    sendMessage: (m, o) => {
      now.sent.push({ id: m.details.id, options: o })
      now.idle = false
    },
  }
  const ctx = {
    mode: 'tui',
    cwd: home,
    hasUI: true,
    ui: { notify: text => now.notes.push(text), setStatus: () => {} },
    isIdle: () => now.idle,
    model: { id: 'claude-x', provider: 'anthropic' },
    sessionManager: { getSessionId: () => SID, getEntries: () => [], getHeader: () => ({ type: 'session', id: SID }) },
    modelRegistry: { getAvailable: () => [], getAll: () => [] },
  }
  const fire = async name => {
    for (const fn of handlers.get(name) ?? []) await fn({}, ctx)
  }
  extension(pi)
  await fire('session_start')
  return {
    now,
    poll: () => t.mock.timers.tick(POLL_MS),
    close: async () => {
      await fire('session_shutdown')
      t.mock.timers.reset()
      for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    },
  }
}

function box(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-busy-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const dir = path.join(home, '.asn', 'pi-inbox', SID)
  fs.mkdirSync(dir, { recursive: true })
  const names = d => (fs.existsSync(d) ? fs.readdirSync(d).filter(n => n.endsWith('.json')).map(n => n.slice(0, -5)).sort() : [])
  return {
    home,
    put: (id, at) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ v: 1, id, to: 'pi-x', text: `內容 ${id}`, at })),
    waiting: () => names(dir),
    done: () => names(path.join(dir, 'done')),
  }
}

test('#7654 pi 忙碌時來的信留在收件匣；中斷這一輪之後照樣交給 pi，不會不見', async t => {
  const b = box(t)
  const s = await open(t, b.home)
  s.now.idle = false
  b.put('mail-1', 1)
  s.poll()
  s.poll()
  assert.deepEqual(s.now.sent, [], '忙碌時不交給 pi 排隊')
  assert.deepEqual(b.waiting(), ['mail-1'])
  assert.deepEqual(b.done(), [], '還沒處理就不能記成處理過')
  assert.deepEqual(s.now.notes, ['ASN 來信 mail-1，做完這一輪就處理'], '只提示一次')
  s.now.idle = true
  s.poll()
  assert.deepEqual(s.now.sent.map(m => m.id), ['mail-1'])
  assert.equal(s.now.sent[0].options.triggerTurn, true)
  assert.deepEqual(b.waiting(), [])
  assert.deepEqual(b.done(), ['mail-1'])
  assert.equal(s.now.notes.length, 1, '交給 pi 時不再提示第二次')
  await s.close()
})

test('#7654 pi 忙碌時被關掉：重開同一段對話，那封信照樣處理，而且只處理一次', async t => {
  const b = box(t)
  const s = await open(t, b.home)
  s.now.idle = false
  b.put('mail-1', 1)
  s.poll()
  await s.close()
  assert.deepEqual(b.waiting(), ['mail-1'])
  const again = await open(t, b.home)
  again.poll()
  assert.deepEqual(again.now.sent.map(m => m.id), ['mail-1'])
  again.now.idle = true
  again.poll()
  assert.equal(again.now.sent.length, 1)
  await again.close()
})

test('#7654 一次來好幾封：做完一封再接下一封，照寄來的先後', async t => {
  const b = box(t)
  const s = await open(t, b.home)
  b.put('mail-b', 2)
  b.put('mail-a', 1)
  b.put('mail-c', 3)
  s.poll()
  assert.deepEqual(s.now.sent.map(m => m.id), ['mail-a'])
  assert.deepEqual(b.waiting(), ['mail-b', 'mail-c'])
  s.poll()
  assert.equal(s.now.sent.length, 1, '第一封還在做')
  for (const id of ['mail-b', 'mail-c']) {
    s.now.idle = true
    s.poll()
    assert.equal(s.now.sent.at(-1).id, id)
  }
  assert.deepEqual(b.waiting(), [])
  await s.close()
})
