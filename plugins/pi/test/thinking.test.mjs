import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { THINKING, parseRequest, switchModel, writeResult } from '../control.mjs'
import { EXT_VERSION, windowRecord } from '../inbox.mjs'
import { tmpDir } from '../../../app/test/helpers/tmp-dir.mjs'

const M = (provider, id) => ({ provider, id })
const LISTS = { available: [M('openai', 'gpt-6'), M('xai', 'grok-5')], all: [M('openai', 'gpt-6'), M('xai', 'grok-5'), M('kimi', 'k3')] }

function fakePi({ allowed = THINKING, accepts = true, level = 'medium' } = {}) {
  const calls = []
  return {
    calls,
    setModel: async m => { calls.push(`model ${m.id}`); if (accepts) level = 'medium'; return accepts },
    setThinkingLevel: l => { calls.push(`thinking ${l}`); level = allowed.includes(l) ? l : 'off' },
    getThinkingLevel: () => level,
  }
}

test('#6999 先換型號再換思考強度，回報實際變成的那一檔', async () => {
  const pi = fakePi()
  assert.deepEqual(await switchModel(pi, LISTS, { provider: 'openai', model: 'gpt-6', thinking: 'high' }), { ok: true, model: 'gpt-6', provider: 'openai', thinking: 'high' })
  assert.deepEqual(pi.calls, ['model gpt-6', 'thinking high'])
  assert.equal((await switchModel(fakePi({ allowed: ['off'] }), LISTS, { provider: null, model: 'grok-5', thinking: 'high' })).thinking, 'off')
})

test('#6999 沒帶思考強度就只換型號，結果跟以前一樣；型號沒換成就不動思考強度', async () => {
  const pi = fakePi()
  assert.deepEqual(await switchModel(pi, LISTS, { provider: null, model: 'gpt-6' }), { ok: true, model: 'gpt-6', provider: 'openai' })
  assert.deepEqual(pi.calls, ['model gpt-6'])
  const refused = fakePi({ accepts: false })
  assert.deepEqual(await switchModel(refused, LISTS, { provider: null, model: 'gpt-6', thinking: 'low' }), { ok: false, error: 'no_api_key' })
  assert.deepEqual(refused.calls, ['model gpt-6'])
  const missing = fakePi()
  assert.equal((await switchModel(missing, LISTS, { provider: null, model: 'k3', thinking: 'low' })).error, 'no_api_key')
  assert.deepEqual(missing.calls, [])
})

test('#6999 這版 pi 沒有思考強度的函式：型號算換成，另外標出思考強度沒換', async () => {
  const { setModel } = fakePi()
  assert.deepEqual(await switchModel({ setModel }, LISTS, { provider: null, model: 'gpt-6', thinking: 'low' }), { ok: true, model: 'gpt-6', provider: 'openai', thinkingError: 'failed' })
})

test('#6999 請求的思考強度只收七檔，不認得就整筆不收；結果檔帶得出去', () => {
  const root = tmpDir('pi-thinking-'), dir = path.join(root, 's1')
  fs.mkdirSync(dir)
  const read = (id, extra) => {
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ v: 1, id, op: 'set_model', model: 'gpt-6', at: 1, ...extra }))
    return parseRequest(path.join(dir, `${id}.json`), id)
  }
  for (const [i, level] of THINKING.entries()) assert.equal(read(`ok${i}`, { thinking: level }).thinking, level)
  for (const [i, bad] of ['ultra', 'HIGH', '', 3, {}].entries()) assert.equal(read(`bad${i}`, { thinking: bad }), null, JSON.stringify(bad))
  assert.ok(!Object.hasOwn(read('none', {}), 'thinking'))
  const saved = result => {
    writeResult(root, 's1', 'r', result, 9)
    return JSON.parse(fs.readFileSync(path.join(dir, 'r.result.json'), 'utf8'))
  }
  assert.deepEqual(saved({ ok: true, model: 'gpt-6', thinking: 'off' }), { v: 1, id: 'r', ok: true, at: 9, model: 'gpt-6', thinking: 'off' })
  assert.equal(saved({ ok: true, model: 'gpt-6', thinkingError: 'failed' }).thinkingError, 'failed')
})

test('#6999 登記檔記目前的思考強度，讀不到或怪值不寫', () => {
  const rec = thinking => windowRecord({ sessionId: 's', name: 'n', pid: 1, cwd: '', state: 'idle', thinking, at: 1 }).thinking
  assert.equal(rec('high'), 'high')
  for (const bad of [undefined, null, '', 'A B', 5, 'x'.repeat(17)]) assert.equal(rec(bad), undefined)
})

test('#6999 電腦端用來認「收得下思考強度」的版本號，跟擴充報的對得上；5、6 版沒有這個功能，不能算', () => {
  const rust = fs.readFileSync(new URL('../../../app/src-tauri/src/bridge/engines/pi_control.rs', import.meta.url), 'utf8')
  const need = Number(/pub const THINKING_EXT: u64 = (\d+);/.exec(rust)[1])
  assert.ok(need > 6 && need <= EXT_VERSION, `${need}`)
})
