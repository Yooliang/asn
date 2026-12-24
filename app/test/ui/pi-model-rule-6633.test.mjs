import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pickSections, startPick } from '../../ui/lib/launch/model-choices.mjs'
import { cleanPiModels } from '../../ui/lib/launch/pi-models.mjs'
import { NO_LIST_NOTE, createPiSwitcher, piChoices, skippedNote } from '../../ui/lib/launch/model-pi.mjs'
import { PI_MODEL_HINT, buildOpRequest, opErrorText, opFormError, parsePiModel, piModelWire } from '../../ui/lib/partner/partner-ops.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'

const vectors = name => JSON.parse(readFileSync(new URL(`../../../shared/test-vectors/${name}.json`, import.meta.url), 'utf8'))
const SPEC = vectors('pi-model-spec'), IDS = vectors('model-id')
const friend = { id: 'P/小丙', node: 'P', agent: '小丙', engine: 'pi', partnerId: 'p_00000000000000000001', model: 'ollama/qwen3:32b' }
const listed = c => c.models.flatMap(m => m.versions).map(v => v.send)
const choicesOf = specs => piChoices(cleanPiModels(specs.map(s => ({ provider: s.slice(0, s.indexOf('/')), model: s.slice(s.indexOf('/') + 1), thinking: 'no' }))), {})
const fast = (api, f, op, input, h) => runPartnerOp(api, f, op, input, { ...h, sleep: async () => {} })

test('#6633 電腦端收得下的都列得出來、送得出去，拆法跟電腦端一樣', () => {
  const withProvider = SPEC.accept.filter(a => a.provider).map(a => a.spec)
  assert.deepEqual(listed(choicesOf(withProvider)).sort(), [...withProvider].sort())
  for (const a of SPEC.accept) {
    assert.deepEqual(parsePiModel(a.spec), { provider: a.provider, model: a.model }, a.spec)
    assert.equal(opFormError(friend, 'model', { model: a.spec }), '', a.spec)
    assert.equal(buildOpRequest(friend, 'model', { model: a.spec }).model, a.wire)
    assert.ok(a.wire.length <= 100)
  }
  for (const bad of SPEC.reject) assert.equal(opFormError(friend, 'model', { model: bad }), PI_MODEL_HINT, bad)
})

test('#6633 統一型號規則裡 pi 收得下的都列；含 +、斜線、中括號的不列，寫出有幾個；不合法的一個都不出現', () => {
  const can = IDS.valid.filter(id => !/[+/[\]]/.test(id) && id.length < 90), cannot = IDS.valid.filter(id => !can.includes(id))
  assert.ok(can.includes('a:b') && can.includes('a@b') && cannot.length >= 5)
  assert.deepEqual(listed(choicesOf(IDS.invalid.filter(id => id === id.trim()).map(id => `p/${id}`))), [])
  const c = choicesOf([...can, ...cannot].map(id => `p/${id}`))
  assert.deepEqual(listed(c), can.map(id => `p/${id}`))
  const [first] = pickSections(c, startPick(c))
  assert.equal(first.note, skippedNote(cannot.length))
  assert.match(first.note, new RegExp(`另有 ${cannot.length} 個`))
  assert.equal(choicesOf(can.map(id => `p/${id}`)).modelNote, '')
})

test('#6633 目前用的是帶冒號的模型：停在那一個', () => {
  const c = piChoices(cleanPiModels([{ provider: 'ollama', model: 'qwen3:32b', thinking: 'no' }]), { model: 'ollama/qwen3:32b' })
  assert.deepEqual([c.now.model, c.now.version], ['ollama', 'qwen3:32b'])
})

test('#6633 讀得到清單但全部切不了：說切不了幾個，不說讀不到', async () => {
  const api = raw => ({ piModels: async () => raw, launchers: async () => ({ machines: [] }), partnerOp: async () => ({ id: 'x' }), partnerOps: async () => ({ ops: [{ id: 'x', status: 'failed', detail: '' }] }) })
  const ask = raw => createPiSwitcher({ api: api(raw), selfNode: 'P', run: fast }).query(friend)
  assert.equal((await ask([{ provider: 'openrouter', model: 'meta/llama-3' }])).reason, skippedNote(1))
  assert.equal((await ask([])).reason, NO_LIST_NOTE)
})

test('#6633 後台還是舊版、不收冒號：寫成白話，不說使用者打錯', async () => {
  const say = async (model, message) => (await fast({ partnerOp: async () => { throw new Error(message) } }, friend, 'model', { model })).text
  assert.match(await say('ollama/qwen3:32b', '後台 HTTP 400 bad_model'), /ASN 服務還不收這種模型名稱/)
  assert.ok((await say('anthropic/claude-sonnet-5', '後台 HTTP 400 bad_model')).includes(opErrorText(new Error('後台 HTTP 400 bad_model'))))
  assert.doesNotMatch(await say('ollama/qwen3:32b', '後台 HTTP 500 internal'), /還不收這種/)
})
