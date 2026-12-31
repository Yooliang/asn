import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnModelPicker } from '../../ui/lib/launch/model-picker.mjs'
import { nowText, pickChange, pickModel, pickSections, startPick } from '../../ui/lib/launch/model-choices.mjs'
import { createGrokSwitcher, grokChoices } from '../../ui/lib/launch/model-grok.mjs'
import { modelRoute } from '../../ui/lib/launch/model-switch.mjs'
import { ACP_MODEL_HINT, buildOpRequest, infoRows, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'

const IDS = [...fs.readFileSync(new URL('../../src-tauri/tests/fixtures/grok-models/logged-in.txt', import.meta.url), 'utf8').matchAll(/^\s*[-*]\s+(\S+)/gm)].map(m => m[1])
const MODELS = [...IDS, 'claude-sonnet-5'].map(id => ({ id, name: id }))
const ok = { vendor: 'grok', status: 'ok', models: MODELS }
const failed = code => ({ vendor: 'grok', status: 'unavailable', code, models: [] })
const friend = { id: 'P/Grok', node: 'P', agent: 'Grok', engine: 'grok', model: IDS[1] }
const list = MODELS.map(({ id }) => ({ id, label: id }))
const INFO = { kind: 'acp', model: IDS[1], effort: 'high', efforts: ['low', 'high'], efforts_by_model: { [IDS[0]]: ['low', 'medium', 'high', 'xhigh'], [IDS[1]]: ['low', 'high'] } }
const told = result => async () => ({ phase: 'done', done: true, result })
const silent = async () => ({ phase: 'failed', done: true, text: '沒有成功' })
const levels = (c, sel) => pickSections(c, sel).find(s => s.key === 'effort')?.items.map(i => i.label)
const local = (replies, asked = []) => ({ agentModels: async a => { asked.push(a); return { models: [replies.shift()] } }, launchers: async () => assert.fail('這台不用問別台') })

test('#6998 清單照原文一個一格，不是 grok 開頭的也列；沒有版本那一段，電腦沒講檔位就沒有思考強度那一段', () => {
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
  const st = await createGrokSwitcher({ api: local([ok], asked), selfNode: 'P', run: told(INFO) }).query(friend, { force: true })
  assert.deepEqual([st.state, st.reason, asked], ['ready', '', [{ vendor: 'grok', force: true }]])
  assert.equal(st.choices.typed, undefined)
  const machines = [{ node: 'P', launcher: { profiles: [], models: [{ vendor: 'gemini', status: 'ok', models: [{ id: 'x', name: 'x' }] }, ok] }, online: true }]
  const far = await createGrokSwitcher({ api: { agentModels: async () => assert.fail('不能拿這台的頂替'), launchers: async () => ({ machines }) }, selfNode: 'Q', run: told(INFO) }).query(friend)
  assert.deepEqual(far.choices.models.map(m => m.id), MODELS.map(m => m.id))
})

test('#6998 讀不到清單：沒登入、沒安裝、版本太舊各寫對原因，都還能自己輸入代號', async () => {
  for (const [code, why] of [['not_logged_in', /Grok 還沒登入/], ['not_installed', /沒有安裝 Grok/], ['unsupported', /版本太舊/]]) {
    const st = await createGrokSwitcher({ api: local([failed(code)]), selfNode: 'P', run: silent }).query(friend)
    assert.match(st.reason, why)
    assert.equal(nowText(st.choices), IDS[1], '目前用的照名單回報寫')
    assert.match(st.choices.typed.note, /可以自己輸入代號/)
  }
})

test('#6998 對話框：自己輸入的代號格式不對不能送，對了按「切換」送出原文', async () => {
  const m = mountComponent(AsnModelPicker, { friend, switcher: createGrokSwitcher({ selfNode: 'P', api: local([failed('not_logged_in')]), run: told(INFO) }) })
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
    assert.match(text(), /不會重開，對話保留/)
    await m.trigger(go(), 'click')
    await settle()
    assert.deepEqual(m.emitted('run'), [[{ op: 'model', input: { model: 'grok-5', effort: '' } }]])
  } finally { m.unmount() }
})

test('#6998 走哪條路：Grok 內建通道走這張的，雲端的 Grok 不是', () => {
  for (const selfNode of ['P', 'Q']) assert.equal(modelRoute(friend, selfNode), 'grok')
  assert.equal(modelRoute({ ...friend, kind: 'grok' }, 'P'), '')
  assert.equal(modelRoute({ ...friend, engine: 'agy' }, 'P'), 'worker')
})

test('#6998 思考強度照那台電腦講的列：每個型號各有各的檔位，沒有的不列', () => {
  const c = grokChoices(list, 'grok-old', INFO), start = startPick(c)
  assert.equal(nowText(c), `${IDS[1]}，思考強度：高`, '目前用哪個照詳情，不照名單')
  assert.deepEqual(levels(c, start), ['低', '高'])
  assert.deepEqual(levels(c, pickModel(c, start, IDS[0])), ['低', '中', '高', '很高'])
  assert.equal(levels(c, pickModel(c, start, 'claude-sonnet-5')), undefined)
  assert.deepEqual(pickChange(c, { ...start, effort: 'low' }), { effort: 'low' }, '只換檔位就不動型號')
  assert.deepEqual(pickChange(c, pickModel(c, start, IDS[0])), { model: IDS[0], effort: 'high' }, '換型號時連原本的檔位一起帶')
  assert.deepEqual(pickChange(c, pickModel(c, start, 'claude-sonnet-5')), { model: 'claude-sonnet-5' })
  assert.deepEqual(levels(grokChoices(list, null, { ...INFO, efforts_by_model: {} }), start), ['低', '高'], '型號太多沒全講時，目前這個還是看得到')
})

test('#6998 換型號後留著新型號沒有的檔位：寫讀不到，不亂標', () => {
  const c = grokChoices(list, null, { ...INFO, effort: null })
  assert.equal(nowText(c), `${IDS[1]}（讀不到思考強度）`)
  assert.deepEqual(pickChange(c, { ...startPick(c), effort: 'high' }), { effort: 'high' })
})

test('#6998 電腦太舊、讀不到設定：都講原因，模型照樣能換', async () => {
  const ask = run => createGrokSwitcher({ api: local([ok]), selfNode: 'P', run }).query(friend)
  const old = await ask(told({ kind: 'acp', model: IDS[1] }))
  assert.equal(old.reason, '')
  assert.match(pickSections(old.choices, startPick(old.choices))[0].note, /ASN 還不能換思考強度/)
  const down = await ask(told({ kind: 'acp', model: IDS[1], process_running: false }))
  assert.match(pickSections(down.choices, startPick(down.choices))[0].note, /現在沒有在跑/, '沒在跑不能寫成電腦太舊')
  const lost = await ask(silent)
  assert.match(lost.reason, /讀不到這位夥伴現在的設定/)
  assert.equal(lost.choices.models.length, MODELS.length)
  const none = await ask(told({ ...INFO, efforts_by_model: {}, efforts: undefined, effort: undefined }))
  assert.deepEqual([none.reason, none.choices.modelNote, levels(none.choices, startPick(none.choices))], ['', '', undefined], '型號本來就沒有檔位，不能寫成電腦太舊')
})

test('#6998 對話框按檔位再按「切換」：只送檔位；結果照電腦回的寫', async () => {
  const m = mountComponent(AsnModelPicker, { friend, switcher: createGrokSwitcher({ selfNode: 'P', api: local([ok]), run: told(INFO) }) })
  const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
  let sent
  try {
    await settle()
    await m.trigger(m.document.body.querySelector('[data-pick="effort"] [data-value="low"]'), 'click')
    await settle()
    await m.trigger([...m.document.body.querySelectorAll('.asn-actions button')].find(b => b.textContent.trim() === '切換'), 'click')
    await settle()
    sent = m.emitted('run')[0][0]
  } finally { m.unmount() }
  assert.deepEqual(buildOpRequest({ ...friend, partnerId: 'p_00000000000000000001' }, sent.op, sent.input), { node: 'P', op: 'model', partner_id: 'p_00000000000000000001', effort: 'low' })
  const answer = async (result, input = sent.input) => (await runPartnerOp({ partnerOp: async () => ({ id: 'x' }), partnerOps: async () => ({ ops: [{ id: 'x', status: 'ok', result }] }) }, friend, 'model', input, { sleep: async () => {} })).text
  assert.equal(await answer({ kind: 'acp', effort: 'low', effort_saved: true }), '已切換思考強度。')
  assert.match(await answer({ kind: 'acp', effort: 'low', effort_saved: false }), /思考強度沒能記下來/)
  assert.match(await answer({ kind: 'acp', model: 'm', saved: true, effort: 'low', effort_saved: false }, { model: 'm', effort: 'low' }), /思考強度沒能記下來/)
  assert.match(opProgressView({ status: 'ok', result: { model: 'm', saved: false, effort: 'low', effort_saved: false } }, { op: 'model' }).text, /模型和思考強度都沒能記下來/)
  assert.ok(infoRows(INFO, friend).some(row => JSON.stringify(row).includes('思考強度') && JSON.stringify(row).includes('高')))
})
