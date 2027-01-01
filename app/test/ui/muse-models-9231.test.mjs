import { test } from 'node:test'
import assert from 'node:assert/strict'
import { launchModelChoices } from '../../ui/lib/launch/model-catalog.mjs'
import { createMuseSwitcher } from '../../ui/lib/launch/model-muse.mjs'
import { nowText, pickChange, pickModel, pickSections, startPick } from '../../ui/lib/launch/model-choices.mjs'
import { modelRoute } from '../../ui/lib/launch/model-switch.mjs'
import { modelSwitcherFor } from '../../ui/lib/launch/model-switchers.mjs'
import { buildOpRequest } from '../../ui/lib/partner/partner-ops.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { LAUNCH_MODEL_RULES, remoteLaunchModelChoice } from '../../ui/lib/launch/remote-launch-models.mjs'

const friend = { id: 'P/小繆', node: 'P', agent: '小繆', nick: '小繆', engine: 'muse-code', model: 'muse-ember-1.1' }
const models = [{ id: 'muse-spark-1.2', name: 'muse-spark-1.2' }, { id: 'muse-ember-1.1', name: 'muse-ember-1.1' }]
const ok = { vendor: 'muse', status: 'ok', models }
const row = { id: 'muse', profileId: 'muse' }
const there = vendors => ({ launch_model: true, launch_model_vendors: vendors, profiles: [{ id: 'muse', engine: 'acp', mode: 'background' }] })

test('#9231 開新夥伴：這台的 Muse 可以選型號；別台要說它收 Muse 的型號才給選', () => {
  assert.deepEqual(launchModelChoices('muse', 'acp'), { show: true, kind: 'list', vendor: 'muse', models: [], note: '' })
  assert.equal(remoteLaunchModelChoice(there(['claude', 'gemini', 'muse']), row, 'acp').vendor, 'muse')
  const old = remoteLaunchModelChoice(there(['claude', 'gemini']), row, 'acp')
  assert.deepEqual([old.show, Boolean(old.note)], [false, true])
  assert.deepEqual(['gemini', 'codex', 'muse', '別家'].map(LAUNCH_MODEL_RULES.vendorLabel), ['Gemini', 'Codex', 'Muse Code', '別家'])
})

const info = { engine: 'muse-code', model: 'muse-ember-1.1', effort: 'high', efforts: ['low', 'high', 'max', 'ultra'], model_efforts: { 'muse-spark-1.2': ['low', 'medium', 'high'] } }
const answers = (result, sent = []) => ({ partnerOp: async o => { sent.push(o); return { id: 'x' } }, partnerOps: async () => ({ ops: [{ id: 'x', status: result ? 'ok' : 'failed', detail: '', result }] }) })
const fast = (api, f, op, input, h) => runPartnerOp(api, f, op, input, { ...h, sleep: async () => {} })
const here = { ...friend, partnerId: 'p_00000000000000000001' }
const ask = (result, lists = [ok]) => createMuseSwitcher({ api: { ...answers(result), agentModels: async () => ({ models: lists }) }, selfNode: 'P', run: fast }).query(here)
const levels = (c, sel) => pickSections(c, sel).find(s => s.key === 'effort')?.items.map(i => i.label)

test('#9231 對話中切換：向 Muse 要清單，現在用的那個標出來；雲端的 Muse 不走這條', async () => {
  const asked = []
  const api = { ...answers(info), agentModels: async a => { asked.push(a); return { models: [ok] } }, launchers: async () => assert.fail('這台不用問別台') }
  const st = await modelSwitcherFor(friend, { selfNode: 'P', api }).query(here, { force: true })
  assert.deepEqual(asked, [{ vendor: 'muse', force: true }])
  assert.deepEqual(st.choices.models.map(m => m.id), models.map(m => m.id))
  assert.equal(nowText(st.choices), 'muse-ember-1.1，思考強度：高')
  assert.match(st.choices.effect, /不會重開，對話保留/)
  assert.deepEqual(['P', 'Q'].map(n => modelRoute(friend, n)), ['muse', 'muse'])
  assert.notEqual(modelRoute({ ...friend, engine: 'muse' }, 'P'), 'muse')
})

test('#9231 讀不到清單：說是 Muse Code 沒登入，還是可以自己輸入代號', async () => {
  const st = await ask(info, [{ vendor: 'muse', status: 'unavailable', code: 'not_logged_in', models: [] }])
  assert.match(st.reason, /Muse Code 還沒登入/)
  assert.match(st.choices.typed.note, /可以自己輸入代號/)
  assert.match(st.choices.typed.placeholder, /muse-spark/)
  assert.match(st.choices.typed.problem('a b'), /型號代號|模型代號/)
})

test('#9231 思考強度：照 Muse Code 自己講的檔位列，每個型號各有各的；它沒講的型號不列', async () => {
  const { state, reason, choices: c } = await ask(info), start = startPick(c)
  assert.deepEqual([state, reason, levels(c, start)], ['ready', '', ['低', '高', '最高', 'Ultra']])
  assert.deepEqual(levels(c, pickModel(c, start, 'muse-spark-1.2')), ['低', '中', '高'])
  const { model_efforts, ...quiet } = info, { choices: q } = await ask(quiet)
  assert.equal(levels(q, pickModel(q, startPick(q), 'muse-spark-1.2')), undefined)
  assert.deepEqual(pickChange(c, { ...start, effort: 'max' }), { effort: 'max' })
})

test('#9231 只換思考強度：送給那位夥伴，說的是它實際變成的那一檔', async () => {
  const sent = [], { op, input } = createMuseSwitcher({ api: {}, selfNode: 'P' }).request({ effort: 'ultra' })
  assert.deepEqual(buildOpRequest(here, op, input), { node: 'P', op: 'model', partner_id: here.partnerId, effort: 'ultra' })
  const said = async effort => (await fast(answers({ kind: 'acp', effort, effort_saved: true }, sent), here, op, input)).text
  assert.equal(await said('ultra'), '已切換思考強度。')
  assert.match(await said('xhigh'), /很高/)
  assert.deepEqual(sent.map(o => o.effort), ['ultra', 'ultra'])
})

test('#9231 列不出思考強度：那台太舊、沒有在跑、讀不到，原因各寫各的，型號都還能換', async () => {
  const { effort, efforts, model_efforts, ...old } = info
  const note = async r => { const { choices: c, reason } = await ask(r); assert.equal(levels(c, startPick(c)), undefined); return reason || pickSections(c, startPick(c))[0].note }
  assert.match(await note(old), /還不能換思考強度/)
  assert.match(await note({ ...old, efforts: [], process_running: false }), /沒有在跑/)
  assert.match(await note(null), /讀不到這位夥伴現在的設定/)
})
