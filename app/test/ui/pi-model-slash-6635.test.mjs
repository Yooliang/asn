import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cleanPiModels } from '../../ui/lib/launch/pi-models.mjs'
import { isValidModelId } from '../../ui/lib/launch/model-id.mjs'
import { piChoices } from '../../ui/lib/launch/model-pi.mjs'
import { PI_MODEL_HINT, buildOpRequest, opFormError, parsePiModel } from '../../ui/lib/partner/partner-ops.mjs'

const vectors = name => JSON.parse(readFileSync(new URL(`../../../shared/test-vectors/${name}.json`, import.meta.url), 'utf8'))
const SPEC = vectors('pi-model-spec'), IDS = vectors('model-id')
const friend = { id: 'P/小丙', node: 'P', agent: '小丙', engine: 'pi', partnerId: 'p_00000000000000000001' }
const listed = c => c.models.flatMap(m => m.versions.map(v => v.send))

test('#6635 收得下的都送得出去：只用第一個斜線拆，送出的寫法後台也收', () => {
  for (const a of SPEC.accept) {
    assert.deepEqual(parsePiModel(a.spec), { provider: a.provider, model: a.model }, a.spec)
    assert.equal(opFormError(friend, 'model', { model: a.spec }), '', a.spec)
    assert.equal(buildOpRequest(friend, 'model', { model: a.spec }).model, a.wire)
    assert.ok(isValidModelId(a.wire), a.wire)
  }
  for (const bad of SPEC.reject) assert.equal(opFormError(friend, 'model', { model: bad }), PI_MODEL_HINT, bad)
})

test('#6635 選單列得出 OpenRouter 的兩層斜線型號，現在用的那個有選起來', () => {
  const rows = SPEC.accept.filter(a => a.provider).map(a => ({ provider: a.provider, model: a.model }))
  const c = piChoices(cleanPiModels(rows), { model: 'openrouter/anthropic/claude-sonnet-5' })
  assert.deepEqual(listed(c).sort(), SPEC.accept.filter(a => a.provider).map(a => a.spec).sort())
  assert.deepEqual([c.now.model, c.now.version], ['openrouter', 'anthropic/claude-sonnet-5'])
})

test('#6635 統一規則的型號只有帶中括號、加上提供者會太長的不列；不合法的一個都不出現', () => {
  const list = ids => listed(piChoices(cleanPiModels(ids.map(model => ({ provider: 'p', model }))), {}))
  assert.deepEqual(list(IDS.valid), IDS.valid.filter(id => !/[[\]]/.test(id) && id.length <= 97).map(id => `p/${id}`))
  assert.deepEqual(list(IDS.invalid.filter(id => id === id.trim())), [])
})
