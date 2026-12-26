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
const SID = '11111111-1111-4111-8111-111111111111'

async function run(t, flag) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-login-'))
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, ASN_PI_LOGIN: process.env.ASN_PI_LOGIN }
  Object.assign(process.env, { HOME: home, USERPROFILE: home })
  delete process.env.ASN_PI_LOGIN
  if (flag) process.env.ASN_PI_LOGIN = flag
  const handlers = new Map(), typed = [], sent = []
  const say = (...a) => sent.push(a)
  extension({ on: (n, fn) => handlers.set(n, [...(handlers.get(n) ?? []), fn]), registerTool: () => {}, getSessionName: () => undefined, sendMessage: say, sendUserMessage: say })
  const ctx = {
    mode: 'tui', cwd: home, hasUI: true, isIdle: () => true, model: undefined,
    ui: { setEditorText: s => typed.push(s), setStatus: () => {}, notify: () => {} },
    sessionManager: { getSessionId: () => SID, getEntries: () => [], getHeader: () => ({ type: 'session', id: SID }) },
    modelRegistry: { getAvailable: () => [], getAll: () => [] },
  }
  const fire = async n => { for (const fn of handlers.get(n) ?? []) await fn({}, ctx) }
  t.after(async () => {
    await fire('session_shutdown')
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
    fs.rmSync(home, { recursive: true, force: true })
  })
  await fire('session_start')
  return { typed, sent, fire, listed: () => fs.existsSync(path.join(home, '.asn', 'pi-windows', `${SID}.json`)) }
}

test('#6602 登入視窗：開場把 /login 打進輸入列、不送出，也不登記到名單；換新對話不再打一次', async t => {
  const w = await run(t, '1')
  assert.deepEqual(w.typed, ['/login'])
  assert.deepEqual(w.sent, [])
  assert.equal(w.listed(), false)
  await w.fire('session_start')
  assert.deepEqual(w.typed, ['/login'])
})

test('#6602 一般的 pi 夥伴：不動輸入列，照樣登記到名單', async t => {
  const w = await run(t, '')
  assert.deepEqual(w.typed, [])
  assert.equal(w.listed(), true)
})
