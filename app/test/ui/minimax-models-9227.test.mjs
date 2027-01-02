import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { launchModelChoices } from '../../ui/lib/launch/model-catalog.mjs'
import { nowText, pickChange, pickModel, pickSections, startPick } from '../../ui/lib/launch/model-choices.mjs'
import { createMinimaxSwitcher } from '../../ui/lib/launch/model-minimax.mjs'
import { modelRoute } from '../../ui/lib/launch/model-switch.mjs'
import { modelSwitcherFor } from '../../ui/lib/launch/model-switchers.mjs'
import { LAUNCH_MODEL_RULES, remoteLaunchModelChoice } from '../../ui/lib/launch/remote-launch-models.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'

const REAL = JSON.parse(fs.readFileSync(new URL('../../src-tauri/tests/fixtures/mcode-acp/effort-0.9.4.json', import.meta.url), 'utf8'))
const rows = REAL.session_new.result.configOptions.find(o => o.id === 'model').options
const shown = value => value.split('/').pop().replaceAll('#', '-')
const models = rows.map(r => ({ id: shown(r.value), name: shown(r.value) }))
const efforts = Object.fromEntries(rows.flatMap(r => { const l = r._meta['minimax-code/model'].thinking.effortOptions; return l ? [[shown(r.value), l]] : [] }))
const ok = { vendor: 'minimax', status: 'ok', models, efforts }
const LEVELS = ['低', '中', '高', '很高', '最高']
const friend = { id: 'P/小米', node: 'P', agent: '小米', nick: '小米', engine: 'minimax', model: 'MiniMax-M4', partnerId: 'p_00000000000000000001' }
const INFO = { engine: 'minimax', model: 'MiniMax-M4', effort: 'high', efforts: efforts['MiniMax-M4'], process_running: true }
const fast = (api, f, op, input, h) => runPartnerOp(api, f, op, input, { ...h, sleep: async () => {} })
const answers = result => ({ partnerOp: async () => ({ id: 'x' }), partnerOps: async () => ({ ops: [{ id: 'x', status: result ? 'ok' : 'failed', detail: '', result }] }) })
const ask = (info, entry = ok) => createMinimaxSwitcher({ api: { ...answers(info), agentModels: async () => ({ models: [entry] }) }, selfNode: 'P', run: fast }).query(friend)
const levels = (c, sel) => pickSections(c, sel).find(s => s.key === 'effort')?.items.map(i => i.label)
const row = { id: 'minimax', profileId: 'mcode' }
const there = vendors => ({ launch_model: true, launch_model_vendors: vendors, profiles: [{ id: 'mcode', engine: 'acp', mode: 'background' }] })

test('#9227 開新夥伴：用 MiniMax 自己的程式可以選型號，經 pi 開的照舊走 pi；別台要說它收才給選，太舊就說明', () => {
  assert.deepEqual(launchModelChoices('minimax', 'acp'), { show: true, kind: 'list', vendor: 'minimax', models: [], note: '' })
  assert.equal(launchModelChoices('minimax', 'pi').show, false)
  assert.equal(remoteLaunchModelChoice(there(['claude', 'gemini', 'minimax']), row, 'acp').vendor, 'minimax')
  const old = remoteLaunchModelChoice(there(['claude', 'gemini']), row, 'acp')
  assert.equal(old.show, false)
  assert.match(old.note, /不能替這一家選型號/)
  const older = remoteLaunchModelChoice({ ...there(), launch_model_vendors: undefined }, row, 'acp')
  assert.match(older.note, /ASN 版本較舊/)
  assert.equal(LAUNCH_MODEL_RULES.vendorLabel('minimax'), 'MiniMax Code')
})

test('#9227 對話中：真的 mcode 列的型號，能調的才有思考強度；換過去也知道有哪幾檔', async () => {
  assert.deepEqual(Object.keys(efforts), ['MiniMax-M4', 'MiniMax-M3.1-Flash'])
  const { state, reason, choices: c } = await ask(INFO), start = startPick(c)
  assert.deepEqual([state, reason, c.models.map(m => m.id)], ['ready', '', models.map(m => m.id)])
  assert.equal(nowText(c), 'MiniMax-M4，思考強度：高')
  assert.deepEqual(levels(c, start), LEVELS)
  assert.deepEqual(levels(c, pickModel(c, start, 'MiniMax-M3.1-Flash')), LEVELS)
  assert.equal(levels(c, pickModel(c, start, 'MiniMax-M3-thinking')), undefined)
  assert.deepEqual(pickChange(c, { ...start, effort: 'low' }), { effort: 'low' })
  assert.deepEqual(pickChange(c, pickModel(c, start, 'MiniMax-M3-thinking')), { model: 'MiniMax-M3-thinking' })
})

test('#9227 現在用的型號照那台當下說的；舊版 mcode 的「預設」那一檔也看得懂', async () => {
  const { choices: c } = await ask({ ...INFO, model: 'MiniMax-M3.1-Flash', effort: 'default', efforts: ['default', 'low'] })
  assert.equal(nowText(c), 'MiniMax-M3.1-Flash，思考強度：預設')
  assert.deepEqual(levels(c, startPick(c)), ['預設', '低'])
})

test('#9227 沒有在跑、讀不到設定、那台太舊：不列思考強度並說原因，模型照樣可以換', async () => {
  const { efforts: _, effort, ...older } = INFO
  const cases = [[{ ...INFO, effort: undefined, efforts: [], process_running: false }, /沒有在跑/], [null, /讀不到這位夥伴現在的設定/], [older, /還不能換思考強度/]]
  for (const [info, why] of cases) {
    const st = await ask(info), start = startPick(st.choices)
    assert.match(st.reason + pickSections(st.choices, start)[0].note, why)
    for (const id of ['MiniMax-M4', 'MiniMax-M3.1-Flash']) assert.equal(levels(st.choices, pickModel(st.choices, start, id)), undefined, `${id} ${why}`)
    assert.deepEqual(pickChange(st.choices, pickModel(st.choices, start, 'MiniMax-M3.1-Flash')), { model: 'MiniMax-M3.1-Flash' })
  }
})

test('#9227 讀不到清單：說是 MiniMax Code 沒登入，還是可以自己輸入代號', async () => {
  const st = await ask(INFO, { vendor: 'minimax', status: 'unavailable', code: 'not_logged_in', models: [] })
  assert.match(st.reason, /MiniMax Code 還沒登入/)
  assert.match(st.choices.typed.placeholder, /MiniMax-M4/)
  assert.match(st.choices.typed.problem('a b'), /模型代號/)
})

test('#9227 走哪條路：這台、別台都走 MiniMax 這條；經 pi 開的走 pi', () => {
  assert.deepEqual(['P', 'Q'].map(n => modelRoute(friend, n)), ['minimax', 'minimax'])
  assert.equal(modelRoute({ ...friend, engine: 'pi', model: 'minimax/MiniMax-M3' }, 'P'), 'pi')
  assert.deepEqual(modelSwitcherFor(friend, { selfNode: 'P', api: {} }).request({ model: 'MiniMax-M4', effort: 'low' }), { op: 'model', input: { model: 'MiniMax-M4', effort: 'low' } })
})
