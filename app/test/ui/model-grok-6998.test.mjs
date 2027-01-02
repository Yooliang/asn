import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnModelPicker } from '../../ui/lib/launch/model-picker.mjs'
import { nowText, pickChange, pickModel, pickSections, startPick } from '../../ui/lib/launch/model-choices.mjs'
import { createGrokSwitcher } from '../../ui/lib/launch/model-grok.mjs'
import { effortChoices } from '../../ui/lib/launch/model-worker.mjs'
import { modelRoute } from '../../ui/lib/launch/model-switch.mjs'
import { modelSwitcherFor } from '../../ui/lib/launch/model-switchers.mjs'
import { ACP_MODEL_HINT, buildOpRequest } from '../../ui/lib/partner/partner-ops.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'

const IDS = [...fs.readFileSync(new URL('../../src-tauri/tests/fixtures/grok-models/logged-in.txt', import.meta.url), 'utf8').matchAll(/^\s*[-*]\s+(\S+)/gm)].map(m => m[1])
const MODELS = [...IDS, 'claude-sonnet-5'].map(id => ({ id, name: id }))
const ok = { vendor: 'grok', status: 'ok', models: MODELS }
const failed = code => ({ vendor: 'grok', status: 'unavailable', code, models: [] })
const friend = { id: 'P/Grok', node: 'P', agent: 'Grok', engine: 'grok', model: IDS[1] }
const list = MODELS.map(({ id }) => ({ id, label: id }))
const local = (replies, asked = []) => ({ ...answers(INFO), agentModels: async a => { asked.push(a); return { models: [replies.shift()] } }, launchers: async () => assert.fail('這台不用問別台') })

test('#6998 清單照原文一個一格，不是 grok 開頭的也列；沒有版本與思考強度那兩段', () => {
  assert.ok(IDS.length >= 3, IDS.join())
  const c = effortChoices(list, IDS[1]), start = startPick(c)
  assert.deepEqual(pickSections(c, start).map(s => [s.key, s.items.map(i => i.label)]), [['model', MODELS.map(m => m.id)]])
  assert.equal(nowText(c), IDS[1])
  assert.deepEqual(pickChange(c, start), {})
  assert.deepEqual(pickChange(c, pickModel(c, start, 'claude-sonnet-5')), { model: 'claude-sonnet-5' })
  assert.equal(nowText(effortChoices(list, 'grok-old')), 'grok-old')
  assert.equal(nowText(effortChoices(list, null)), '讀不到目前用的模型')
})

test('#6998 這台向本機讀 grok 的清單，別台與手機讀那台回報的', async () => {
  const asked = []
  const st = await createGrokSwitcher({ api: local([ok], asked), selfNode: 'P' }).query(friend, { force: true })
  assert.deepEqual([st.state, st.reason, asked], ['ready', '', [{ vendor: 'grok', force: true }]])
  assert.equal(st.choices.typed, undefined)
  const machines = [{ node: 'P', launcher: { profiles: [], models: [{ vendor: 'gemini', status: 'ok', models: [{ id: 'x', name: 'x' }] }, ok] }, online: true }]
  const far = await createGrokSwitcher({ api: { ...answers(INFO), agentModels: async () => assert.fail('不能拿這台的頂替'), launchers: async () => ({ machines }) }, selfNode: 'Q' }).query(friend)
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
  const m = mountComponent(AsnModelPicker, { friend, switcher: createGrokSwitcher({ selfNode: 'P', api: local([failed('not_logged_in')]), run: fast }) })
  const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
  const text = () => m.document.body.textContent
  const go = () => [...m.document.body.querySelectorAll('.asn-actions button')].find(b => b.textContent.trim() === '切換')
  try {
    await settle()
    const input = m.document.body.querySelector('input[aria-label="模型"]')
    const type = async v => { input.value = v; await m.trigger(input, 'input'); await settle() }
    assert.match(text(), /Grok 還沒登入[^]*可以自己輸入代號/)
    await type('xai//grok-5')
    assert.ok(text().includes(ACP_MODEL_HINT))
    assert.equal(go().hasAttribute('disabled'), true)
    await type('grok-5')
    assert.match(text(), /換成 grok-5/)
    assert.match(text(), /不會重開，對話保留/)
    await m.trigger(go(), 'click')
    await settle()
    assert.deepEqual(m.emitted('run'), [[{ op: 'model', input: { model: 'grok-5' } }]])
  } finally { m.unmount() }
})

test('#6998 走哪條路：Grok 內建通道走這張的，雲端的 Grok 不是', () => {
  for (const selfNode of ['P', 'Q']) assert.equal(modelRoute(friend, selfNode), 'grok')
  assert.equal(modelRoute({ ...friend, kind: 'grok' }, 'P'), '')
  assert.equal(modelRoute({ ...friend, engine: 'agy' }, 'P'), 'worker')
  assert.deepEqual(modelSwitcherFor(friend, { selfNode: 'P', api: {} }).request({ model: 'grok-5', effort: 'low' }), { op: 'model', input: { model: 'grok-5', effort: 'low' } })
})

const INFO = { engine: 'grok', model: IDS[1], effort: 'high', efforts: ['low', 'high'], model_efforts: { [IDS[0]]: ['low', 'medium', 'high', 'xhigh'], [IDS[1]]: ['low', 'high'] } }
const answers = result => ({ partnerOp: async () => ({ id: 'x' }), partnerOps: async () => ({ ops: [{ id: 'x', status: result ? 'ok' : 'failed', detail: '', result }] }) })
const fast = (api, f, op, input, h) => runPartnerOp(api, f, op, input, { ...h, sleep: async () => {} })
const asks = result => createGrokSwitcher({ api: { ...local([ok]), ...answers(result) }, selfNode: 'P', run: fast }).query({ ...friend, partnerId: 'p_00000000000000000001' })
const levels = (c, sel) => pickSections(c, sel).find(s => s.key === 'effort')?.items.map(i => i.label)

test('#6998 思考強度照那台說的列：每個型號各有各的檔位，沒有檔位的不出現那一段', async () => {
  const { state, reason, choices: c } = await asks(INFO), start = startPick(c)
  assert.deepEqual([state, reason], ['ready', ''])
  assert.equal(nowText(c), `${IDS[1]}，思考強度：高`)
  assert.deepEqual(levels(c, start), ['低', '高'])
  assert.deepEqual(levels(c, pickModel(c, start, IDS[0])), ['低', '中', '高', '很高'])
  assert.equal(levels(c, pickModel(c, start, 'claude-sonnet-5')), undefined)
  assert.deepEqual(pickChange(c, { ...start, effort: 'low' }), { effort: 'low' })
  assert.deepEqual(pickChange(c, pickModel(c, start, IDS[0])), { model: IDS[0], effort: 'high' })
  assert.deepEqual(pickChange(c, pickModel(c, start, 'claude-sonnet-5')), { model: 'claude-sonnet-5' })
})

test('#6998 目前的型號以那台當下說的為準，名單晚一步也不會列錯檔位', async () => {
  const { choices: c } = await asks({ ...INFO, model: IDS[0], effort: 'xhigh', efforts: ['low', 'xhigh'] })
  assert.equal(nowText(c), `${IDS[0]}，思考強度：很高`)
  assert.deepEqual(levels(c, startPick(c)), ['低', '很高'])
})

test('#6998 列不出思考強度時說原因：那台太舊、讀不到、沒有在跑、這個型號沒有檔位，四種不一樣；模型都還能換', async () => {
  const { model_efforts, efforts, effort, ...oldInfo } = INFO
  const old = await asks(oldInfo), none = await asks(null), plain = await asks({ ...oldInfo, efforts: [] })
  assert.match(pickSections(old.choices, startPick(old.choices))[0].note, /那台電腦的 ASN 還不能換思考強度/)
  assert.match(none.reason, /讀不到這位夥伴現在的設定/)
  const stopped = await asks({ ...oldInfo, efforts: [], process_running: false })
  assert.match(pickSections(stopped.choices, startPick(stopped.choices))[0].note, /沒有在跑，重開後才看得到思考強度/)
  assert.deepEqual([old.reason, plain.reason, pickSections(plain.choices, startPick(plain.choices))[0].note], ['', '', ''])
  for (const { choices: c } of [old, none, plain]) {
    assert.equal(levels(c, startPick(c)), undefined)
    assert.deepEqual(pickChange(c, pickModel(c, startPick(c), IDS[0])), { model: IDS[0] })
  }
})

test('#6998 格式不對的檔位不列', async () => {
  const { choices: c } = await asks({ ...INFO, efforts: ['low', 'High!', 3, null, 'high'], model_efforts: { [IDS[0]]: 'low' } })
  assert.deepEqual(levels(c, startPick(c)), ['低', '高'])
  assert.equal(levels(c, pickModel(c, startPick(c), IDS[0])), undefined)
})

test('#6998 只換思考強度也送得出去；沒記下來要說', async () => {
  const p = { ...friend, partnerId: 'p_00000000000000000001' }
  const { op, input } = createGrokSwitcher({ api: {}, selfNode: 'P' }).request({ effort: 'low' })
  assert.deepEqual(buildOpRequest(p, op, input), { node: 'P', op: 'model', partner_id: p.partnerId, effort: 'low' })
  const said = async result => (await fast(answers(result), p, op, input)).text
  assert.equal(await said({ kind: 'acp', effort: 'low', effort_saved: true }), '已切換思考強度。')
  assert.equal(await said({ kind: 'acp', effort: 'low', effort_saved: false }), '已切換思考強度，但沒能記下來，開新對話後會回到預設的那一檔。')
  const both = async result => (await fast(answers(result), p, 'model', { model: 'grok-5', effort: 'low' })).text
  assert.equal(await both({ kind: 'acp', model: 'grok-5', effort: 'low', effort_saved: false, saved: false }), '已切換模型與思考強度，但都沒能記下來，重開 ASN 後會回到原本的。')
  assert.match(await both({ kind: 'acp', model: 'grok-5', effort: 'low', effort_saved: true, saved: false }), /已切換模型，但重開 ASN 後會回到原本的模型/)
})

test('#6998 那台一直不回：等一下就先列模型，不讓人乾等三分鐘，也不再一直問', async () => {
  let asked = 0, stop = null
  const run = (api, f, op, input, { cancelled }) => { asked++; stop = cancelled; return new Promise(() => {}) }
  const st = await createGrokSwitcher({ api: local([ok]), selfNode: 'P', run, infoWaitMs: 20 }).query(friend)
  assert.deepEqual([st.state, st.choices.models.length, asked, stop()], ['ready', MODELS.length, 1, true])
  assert.match(st.reason, /讀不到這位夥伴現在的設定/)
})
