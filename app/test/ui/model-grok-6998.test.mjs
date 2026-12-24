import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnModelPicker } from '../../ui/lib/launch/model-picker.mjs'
import { nowText, pickChange, pickModel, pickSections, startPick } from '../../ui/lib/launch/model-choices.mjs'
import { createGrokSwitcher, grokChoices } from '../../ui/lib/launch/model-grok.mjs'
import { modelRoute } from '../../ui/lib/launch/model-switch.mjs'
import { modelSwitcherFor } from '../../ui/lib/launch/model-switchers.mjs'
import { ACP_MODEL_HINT } from '../../ui/lib/partner/partner-ops.mjs'

const IDS = [...fs.readFileSync(new URL('../../src-tauri/tests/fixtures/grok-models/logged-in.txt', import.meta.url), 'utf8').matchAll(/^\s*[-*]\s+(\S+)/gm)].map(m => m[1])
const MODELS = [...IDS, 'claude-sonnet-5'].map(id => ({ id, name: id }))
const ok = { vendor: 'grok', status: 'ok', models: MODELS }
const failed = code => ({ vendor: 'grok', status: 'unavailable', code, models: [] })
const friend = { id: 'P/Grok', node: 'P', agent: 'Grok', engine: 'grok', model: IDS[1] }
const list = MODELS.map(({ id }) => ({ id, label: id }))
const local = (replies, asked = []) => ({ agentModels: async a => { asked.push(a); return { models: [replies.shift()] } }, launchers: async () => assert.fail('這台不用問別台') })

test('#6998 清單照原文一個一格，不是 grok 開頭的也列；沒有版本與思考強度那兩段', () => {
  assert.ok(IDS.length >= 3, IDS.join())
  const c = grokChoices(list, IDS[1]), start = startPick(c)
  assert.deepEqual(pickSections(c, start).map(s => [s.key, s.items.map(i => i.label)]), [['model', MODELS.map(m => m.id)]])
  assert.equal(nowText(c), IDS[1])
  assert.deepEqual(pickChange(c, start), {})
  assert.deepEqual(pickChange(c, pickModel(c, start, 'claude-sonnet-5')), { model: 'claude-sonnet-5' })
  assert.equal(nowText(grokChoices(list, 'grok-old')), 'grok-old')
  assert.equal(nowText(grokChoices(list, null)), '讀不到目前用的模型')
})

test('#6998 這台向本機讀 grok 的清單，別台與手機讀那台回報的', async () => {
  const asked = []
  const st = await createGrokSwitcher({ api: local([ok], asked), selfNode: 'P' }).query(friend, { force: true })
  assert.deepEqual([st.state, st.reason, asked], ['ready', '', [{ vendor: 'grok', force: true }]])
  assert.equal(st.choices.typed, undefined)
  const machines = [{ node: 'P', launcher: { profiles: [], models: [{ vendor: 'gemini', status: 'ok', models: [{ id: 'x', name: 'x' }] }, ok] }, online: true }]
  const far = await createGrokSwitcher({ api: { agentModels: async () => assert.fail('不能拿這台的頂替'), launchers: async () => ({ machines }) }, selfNode: 'Q' }).query(friend)
  assert.deepEqual(far.choices.models.map(m => m.id), MODELS.map(m => m.id))
})

test('#6998 讀不到清單：沒登入、沒安裝、版本太舊各寫對原因，都還能自己輸入代號', async () => {
  for (const [code, why] of [['not_logged_in', /Grok 還沒登入/], ['not_installed', /沒有安裝 Grok/], ['unsupported', /版本太舊/]]) {
    const st = await createGrokSwitcher({ api: local([failed(code)]), selfNode: 'P' }).query(friend)
    assert.match(st.reason, why)
    assert.equal(nowText(st.choices), IDS[1], '目前用的照名單回報寫')
    assert.match(st.choices.typed.note, /可以自己輸入代號/)
  }
})

test('#6998 對話框：自己輸入的代號格式不對不能送，對了按「切換」送出原文', async () => {
  const m = mountComponent(AsnModelPicker, { friend, switcher: modelSwitcherFor(friend, { selfNode: 'P', api: local([failed('not_logged_in')]) }) })
  const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
  const text = () => m.document.body.textContent
  const go = () => [...m.document.body.querySelectorAll('.asn-actions button')].find(b => b.textContent.trim() === '切換')
  try {
    await settle()
    const input = m.document.body.querySelector('input[aria-label="模型"]')
    const type = async v => { input.value = v; await m.trigger(input, 'input'); await settle() }
    assert.match(text(), /Grok 還沒登入[^]*可以自己輸入代號/)
    await type('xai/grok-5')
    assert.ok(text().includes(ACP_MODEL_HINT))
    assert.equal(go().hasAttribute('disabled'), true)
    await type('grok-5')
    assert.match(text(), /換成 grok-5/)
    assert.match(text(), /不會重開。對話會保留/)
    await m.trigger(go(), 'click')
    await settle()
    assert.deepEqual(m.emitted('run'), [[{ op: 'model', input: { model: 'grok-5' } }]])
  } finally { m.unmount() }
})

test('#6998 走哪條路：Grok 內建通道走這張的，雲端的 Grok 不是', () => {
  for (const selfNode of ['P', 'Q']) assert.equal(modelRoute(friend, selfNode), 'grok')
  assert.equal(modelRoute({ ...friend, kind: 'grok' }, 'P'), '')
  assert.equal(modelRoute({ ...friend, engine: 'agy' }, 'P'), 'worker')
})
