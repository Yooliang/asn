import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { nowText, pickChange, pickModel, pickSections, pickText, pickVersion, startPick } from '../../ui/lib/launch/model-choices.mjs'
import { codexChoices, codexModels, createCodexSwitcher } from '../../ui/lib/launch/model-codex.mjs'
import { modelRoute } from '../../ui/lib/launch/model-switch.mjs'
import { modelSwitcherFor } from '../../ui/lib/launch/model-switchers.mjs'
import { barSlots } from '../../ui/lib/chat/actionbar.mjs'
import { REASON, buildOpRequest, isManageable, menuItems } from '../../ui/lib/partner/partner-ops.mjs'
import { modelState } from '../../ui/lib/launch/remote-models.mjs'

const OFFICIAL = JSON.parse(readFileSync(new URL('../../src-tauri/tests/fixtures/codex-models/official-catalog.json', import.meta.url), 'utf8')).models.filter(m => m.visibility === 'list')
const entry = { vendor: 'codex', status: 'ok', code: 'ok', partial: true, models: OFFICIAL.map(m => ({ id: m.slug, name: m.display_name })), efforts: Object.fromEntries(OFFICIAL.map(m => [m.slug, m.supported_reasoning_levels.map(l => l.effort)])) }
const LIST = modelState({ models: [entry] }, 'codex', { where: 'local' }).models
const labels = (c, sel, key) => pickSections(c, sel).find(s => s.key === key)?.items.map(i => i.label)

test('#6996 官方清單的每個代號都拆得出模型與版本，送出去的跟原本逐字相同', () => {
  const sends = codexModels(LIST).flatMap(m => (m.versions.length ? m.versions.map(v => v.send) : [m.id]))
  assert.deepEqual([...sends].sort(), OFFICIAL.map(m => m.slug).sort())
  const c = codexChoices(LIST, { model: 'gpt-5.6-luna', effort: 'high' })
  assert.deepEqual(c.models.map(m => m.label), ['Astra', 'Sol', 'Terra', 'Luna', 'GPT-5.5'])
  assert.deepEqual(labels(c, { model: 'sol', version: '6.2' }, 'version'), ['6.2', '6.1', '6', '5.6'])
  assert.equal(nowText(c), 'Luna 5.6，思考強度：高')
})

test('#6996 版本照數字新到舊排，6.10 比 6.9 新', () => {
  const [sol] = codexModels(['gpt-6.9-sol', 'gpt-6.10-sol', 'gpt-6-sol'].map(id => ({ id, label: id })))
  assert.deepEqual(sol.versions.map(v => v.label), ['6.10', '6.9', '6'])
})

test('#6996 思考強度照那個型號自己的檔位；沒有這一檔就降到最接近的，不會自己跳到更高的 Ultra', () => {
  const c = codexChoices(LIST, { model: 'gpt-6.3-astra', effort: 'persistent' }), start = startPick(c)
  assert.deepEqual(labels(c, start, 'effort'), ['低', '中', '高', '很高', '最高', 'Ultra', 'Persistent'])
  assert.deepEqual(pickChange(c, pickModel(c, start, 'sol')), { model: 'gpt-6.2-sol', effort: 'ultra' })
  assert.deepEqual(pickChange(c, pickModel(c, start, 'luna')), { model: 'gpt-6-luna', effort: 'max' })
  const high = codexChoices(LIST, { model: 'gpt-6-luna', effort: 'high' })
  assert.deepEqual(pickChange(high, pickModel(high, startPick(high), 'sol')), { model: 'gpt-6.2-sol', effort: 'high' })
  assert.deepEqual(pickChange(high, pickVersion(high, startPick(high), '5.6')), { model: 'gpt-5.6-luna', effort: 'high' })
  const gone = codexChoices(LIST, { model: 'gpt-5.5', effort: 'ultra' })
  assert.match(pickSections(gone, startPick(gone)).at(-1).note, /沒有「Ultra」這一檔/)
})

test('#6996 清單沒帶檔位就不列思考強度；讀不到目前的思考強度時只送型號', () => {
  const plain = codexChoices(LIST.map(({ id, label }) => ({ id, label })), { model: 'gpt-6-luna' })
  assert.deepEqual(pickSections(plain, startPick(plain)).map(s => s.key), ['model', 'version'])
  const unknown = codexChoices(LIST, { model: 'gpt-6-luna' })
  assert.match(nowText(unknown), /讀不到思考強度/)
  assert.deepEqual(pickChange(unknown, pickModel(unknown, startPick(unknown), 'sol')), { model: 'gpt-6.2-sol' })
})

test('#6996 目前用的不在清單裡：照原文標出來並說明，不冒充清單裡的', () => {
  const c = codexChoices(LIST, { model: 'gpt-daybreak-blue-latest', effort: 'low' }), sel = startPick(c)
  assert.match(nowText(c), /^gpt-daybreak-blue-latest/)
  assert.match(pickSections(c, sel)[0].note, /不在這台 Codex 列出來的清單裡/)
  assert.deepEqual(pickChange(c, sel), {})
  assert.equal(pickText(c, pickModel(c, sel, 'gpt-5.5')), 'GPT-5.5，思考強度：低')
})

test('#6996 清單帶來的檔位只收小寫英文字，別家的清單不受影響', () => {
  const dirty = modelState({ models: [{ ...entry, efforts: { 'gpt-6-luna': ['low', 'Bad One', 3] } }] }, 'codex', { where: 'local' }).models
  assert.deepEqual(dirty.find(m => m.id === 'gpt-6-luna').efforts, ['low'])
  assert.ok(!('efforts' in dirty.find(m => m.id === 'gpt-6-sol')))
})

const friend = { id: 'P/小乙', node: 'P', agent: '小乙', engine: 'codex', status: 'idle', partnerId: 'p_00000000000000000001', model: 'gpt-6-sol' }
const ctx = { signedIn: true, loaded: true, supported: true, machines: { P: { online: true, launcher: {} } } }
const modelItem = f => menuItems(f, ctx).find(i => i.key === 'model')
const switchedOn = fn => { globalThis.__smokeCodexManage = true; try { return fn() } finally { delete globalThis.__smokeCodexManage } }

test('#6996 真機試過之前入口關著：選單照舊反灰，也沒有對話框', () => {
  assert.deepEqual([modelItem(friend).reason, isManageable(friend), modelRoute(friend, 'P'), modelSwitcherFor(friend, { selfNode: 'P', api: {} })], [REASON.otherEngine, false, '', null])
})

test('#6996 打開 Codex 管理後切換模型能按；離線、還沒對上號的不能按', () => switchedOn(() => {
  assert.equal(modelItem(friend).ok, true)
  assert.ok(isManageable(friend) && !isManageable({ ...friend, engine: 'gemini-old' }))
  assert.match(modelItem({ ...friend, status: 'offline' }).reason, /已離線/)
  assert.ok(modelItem({ ...friend, partnerId: '' }).reason)
  assert.equal(modelRoute({ ...friend, engine: 'cursor' }, 'P'), '')
  for (const selfNode of ['P', 'Q']) {
    assert.equal(modelRoute(friend, selfNode), 'codex')
    const slot = f => barSlots(f, { selfNode, api: {}, ops: ctx }).find(s => s.key === 'model')
    assert.deepEqual([slot(friend).ok, slot({ ...friend, status: 'offline' }).ok], [true, false])
  }
  assert.deepEqual(buildOpRequest(friend, 'model', { model: 'gpt-6.2-sol', effort: 'high' }), { node: 'P', op: 'model', partner_id: friend.partnerId, model: 'gpt-6.2-sol', effort: 'high' })
}))

const switcher = (info, models = entry) => createCodexSwitcher({ api: { agentModels: async () => ({ models: [models] }) }, selfNode: 'P', run: async (_api, _f, op) => { assert.equal(op, 'info'); return info } })
const answered = result => ({ phase: 'done', result })

test('#6996 目前的型號與思考強度照那個視窗回報的，不是名單上的舊值；忙碌時看得到但不能按', async () => {
  const q = await switcher(answered({ engine: 'codex', status: 'idle', model: 'gpt-5.6-luna', effort: 'low' })).query(friend)
  assert.deepEqual([q.state, nowText(q.choices)], ['ready', 'Luna 5.6，思考強度：低'])
  const busy = await switcher(answered({ status: 'busy', model: 'gpt-5.6-luna', effort: 'low' })).query(friend)
  assert.deepEqual([busy.state, busy.reason, busy.choices.models.length > 0], ['busy', '對話進行中，等它閒置再切換', true])
})

test('#6996 按下切換送出型號和思考強度兩項；只選了一項，另一項送空的由那台電腦補', () => {
  const { request } = switcher(answered({ status: 'idle' }))
  assert.deepEqual(request({ model: 'gpt-6.2-sol', effort: 'high' }), { op: 'model', input: { model: 'gpt-6.2-sol', effort: 'high' } })
  assert.deepEqual(request({ effort: 'max' }), { op: 'model', input: { model: '', effort: 'max' } })
})

test('#6996 讀不到清單或問不到那個視窗：寫原因，不給寫死的清單', async () => {
  const none = await switcher(answered({ status: 'idle' }), { vendor: 'codex', status: 'error', code: 'not_installed' }).query(friend)
  assert.ok(none.state === 'none' && none.choices === null && none.reason)
  const lost = await switcher({ phase: 'failed', text: '沒有成功：這類夥伴不支援這個操作' }).query(friend)
  assert.deepEqual(lost, { state: 'none', reason: '這類夥伴不支援這個操作', choices: null })
})

test('#6996 別台電腦的 Codex：後台帶著檔位就選得到思考強度；舊電腦沒帶就只有型號', async () => {
  const ask = models => createCodexSwitcher({ api: { launchers: async () => ({ machines: [{ node: 'P', launcher: { models: [models] } }] }) }, selfNode: 'Q', run: async () => answered({ status: 'idle', model: 'gpt-5.6-luna', effort: 'low' }) }).query(friend)
  const read = async m => { const { choices } = await ask(m); return labels(choices, startPick(choices), 'effort') }
  assert.deepEqual(await read(entry), ['低', '中', '高', '很高', '最高'])
  const { efforts, ...old } = entry
  assert.ok(efforts && !(await read(old))?.length)
})
