import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { AsnModelPicker, pickColumns } from '../../ui/lib/launch/model-picker.mjs'
import { nowText, pickChange, pickModel, pickSections, pickText, pickVersion, startPick } from '../../ui/lib/launch/model-choices.mjs'
import { cleanPiModels } from '../../ui/lib/launch/pi-models.mjs'
import { createPiSwitcher, piChoices } from '../../ui/lib/launch/model-pi.mjs'
import { t as say } from '../../ui/lib/i18n/t.mjs'
import { modelRoute } from '../../ui/lib/launch/model-switch.mjs'
import { modelSwitcherFor } from '../../ui/lib/launch/model-switchers.mjs'
import { PI_MODEL_HINT, buildOpRequest, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { isValidModelId } from '../../ui/lib/launch/model-id.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'

const RAW = [
  { provider: 'minimax', model: 'MiniMax-M2.7', thinking: 'no' }, { provider: 'minimax', model: 'MiniMax-M3.1-Flash', thinking: 'yes' },
  { provider: 'openai-codex', model: 'gpt-6', thinking: 'yes' }, { provider: 'anthropic', model: 'claude-sonnet-5', thinking: 'yes' },
  { provider: 'weird', model: 'a[b]', thinking: 'yes' },
]
const LIST = cleanPiModels(RAW)
const SUMMARY = RAW.slice(2, 4).map(({ provider, model }) => ({ provider, model }))
const friend = { id: 'P/小丙', node: 'P', agent: '小丙', engine: 'pi', partnerId: 'p_00000000000000000001', model: 'anthropic/claude-sonnet-5' }
const at = (model, effort = 'medium') => piChoices(LIST, { model, effort, thinking: true })
const labels = (c, sel, key) => pickSections(c, sel).find(s => s.key === key)?.items.map(i => i.label)
const answers = (result, seen = [], detail = '') => ({ partnerOp: async r => { seen.push(r); return { id: 'x' } }, partnerOps: async () => ({ ops: [{ id: 'x', status: result ? 'ok' : 'failed', detail, result }] }) })
const OLD_ASN = 'pi 視窗目前只能切換模型、改名和關閉，其他操作尚未開放'
const info = extra => ({ engine: 'pi', model: 'anthropic/claude-sonnet-5', effort: 'medium', status: 'idle', ...extra })
const fast = (api, f, op, input, h) => runPartnerOp(api, f, op, input, { ...h, sleep: async () => {} })

test('#6999 先選提供者再選模型，會思考的才有思考強度七檔；後台收不下的名稱不列', () => {
  const c = at('minimax/MiniMax-M3.1-Flash'), sel = startPick(c)
  assert.deepEqual(pickSections(c, sel).map(s => s.label), ['提供者', '模型', '思考強度'])
  assert.deepEqual(labels(c, sel, 'model'), ['minimax', 'openai-codex', 'anthropic'])
  assert.deepEqual(labels(c, sel, 'version'), ['MiniMax-M2.7', 'MiniMax-M3.1-Flash'])
  assert.deepEqual(labels(c, sel, 'effort'), ['關', '最低', '低', '中', '高', '很高', '最高'])
  assert.equal(labels(c, pickVersion(c, sel, 'MiniMax-M2.7'), 'effort'), undefined)
  assert.ok(pickSections(c, sel).flatMap(s => s.items).every(i => i.tag !== '最新'))
  assert.match(pickSections(c, sel).at(-1).note, /pi 會自動換成它有的/)
  for (const v of c.models.flatMap(m => m.versions)) assert.ok(isValidModelId(buildOpRequest(friend, 'model', { model: v.send }).model), v.send)
})

test('#6999 #6635 OpenRouter 名稱裡有 / 的模型：列得出來、送得出去，也認得目前用的就是它', () => {
  const list = cleanPiModels([{ provider: 'openrouter', model: 'z-ai/glm-4.6', thinking: 'yes' }, { provider: 'openrouter', model: 'anthropic/claude-sonnet-5', thinking: 'yes' }])
  const c = piChoices(list, { model: 'openrouter/z-ai/glm-4.6', effort: 'low', thinking: true }), sel = startPick(c)
  assert.equal(nowText(c), 'openrouter z-ai/glm-4.6，思考強度：低')
  const change = pickChange(c, pickVersion(c, sel, 'anthropic/claude-sonnet-5'))
  assert.deepEqual(buildOpRequest(friend, 'model', change), { node: 'P', op: 'model', partner_id: friend.partnerId, model: 'openrouter/anthropic/claude-sonnet-5', effort: 'low' })
})

test('#6999 停在目前用的那一個；不在清單裡就照原文寫，選了提供者先選它的第一個模型', () => {
  assert.equal(nowText(at('anthropic/claude-sonnet-5', 'xhigh')), 'anthropic claude-sonnet-5，思考強度：很高')
  assert.equal(nowText(at('minimax/MiniMax-M2.7', 'off')), 'minimax MiniMax-M2.7')
  const c = at('deepseek/x')
  assert.equal(nowText(c), 'deepseek/x')
  assert.deepEqual(pickChange(c, pickModel(c, startPick(c), 'openai-codex')), { model: 'openai-codex/gpt-6' })
  assert.equal(nowText(at('')), '讀不到目前用的模型')
})

test('#6999 只送有變的；換模型時連原本的思考強度一起帶；從不會思考的模型換過去不會替他送「關」', () => {
  const c = at('anthropic/claude-sonnet-5', 'high'), start = startPick(c)
  assert.deepEqual(pickChange(c, start), {})
  assert.deepEqual(pickChange(c, { ...start, effort: 'off' }), { effort: 'off' })
  assert.deepEqual(pickChange(c, pickModel(c, start, 'openai-codex')), { model: 'openai-codex/gpt-6', effort: 'high' })
  const plain = pickModel(c, start, 'minimax')
  assert.deepEqual([pickText(c, plain), pickChange(c, plain)], ['minimax MiniMax-M2.7', { model: 'minimax/MiniMax-M2.7' }])
  assert.deepEqual(pickChange(c, pickVersion(c, plain, 'MiniMax-M3.1-Flash')), { model: 'minimax/MiniMax-M3.1-Flash', effort: 'high' })
  for (const low of ['off', 'minimal']) {
    const now = at('anthropic/claude-sonnet-5', low)
    assert.deepEqual(pickChange(now, pickModel(now, startPick(now), 'openai-codex')), { model: 'openai-codex/gpt-6', effort: low })
  }
  const off = at('minimax/MiniMax-M2.7', 'off')
  assert.deepEqual(pickChange(off, pickModel(off, startPick(off), 'openai-codex')), { model: 'openai-codex/gpt-6' })
})

test('#6999 思考強度七檔排四格一列，手機才放得下', () => {
  const items = n => Array.from({ length: n }, () => ({ label: '很高' }))
  assert.equal(pickColumns({ key: 'effort', items: items(7) }, 'stack'), 4)
  assert.equal(pickColumns({ key: 'effort', items: items(5) }, 'stack'), 5)
  assert.equal(pickColumns({ key: 'version', items: [{ label: 'claude-sonnet-5' }] }, 'stack'), 2)
})

test('#6999 清單：這台向本機讀，別台與手機讀那台回報的；目前的模型與思考強度問那個視窗', async () => {
  const forced = [], seen = []
  const here = { ...answers(info(), seen), piModels: async f => { forced.push(f); return RAW }, launchers: async () => assert.fail('這台不用問別台') }
  const st = await createPiSwitcher({ api: here, selfNode: 'P', run: fast }).query({ ...friend, model: 'openai-codex/gpt-6' }, { force: true })
  assert.deepEqual([st.state, st.reason, forced, seen.map(r => r.op)], ['ready', '', [true], ['info']])
  assert.equal(nowText(st.choices), 'anthropic claude-sonnet-5，思考強度：中')
  const far = { ...answers(info()), piModels: async () => assert.fail('那台的清單不能拿這台的頂替'), launchers: async () => ({ machines: [{ node: 'P', launcher: { profiles: [], pi_models: SUMMARY }, online: true }] }) }
  const phone = await createPiSwitcher({ api: far, selfNode: 'Q', run: fast }).query(friend)
  assert.deepEqual(phone.choices.models.map(m => m.id), ['openai-codex', 'anthropic'])
  const sections = pickSections(phone.choices, startPick(phone.choices))
  assert.deepEqual([nowText(phone.choices), sections.map(s => s.key), sections[0].note], ['anthropic claude-sonnet-5', ['model', 'version'], say('model.pi_thinking_unknown')])
  const never = { ...far, launchers: async () => ({ machines: [{ node: 'P', launcher: { profiles: [] }, online: true }] }) }
  const typed = await createPiSwitcher({ api: never, selfNode: 'Q', run: fast }).query(friend)
  assert.deepEqual([typed.reason, typed.choices.modelNote, typeof typed.choices.typed.problem], [say('model.pi_no_list'), '', 'function'])
})

test('#6999 那台電腦或 pi 擴充太舊：照樣能換模型，不列思考強度並寫明原因', async () => {
  const ask = (result, detail) => createPiSwitcher({ api: { ...answers(result, [], detail), piModels: async () => RAW }, selfNode: 'P', run: fast }).query(friend)
  const { effort, ...noEffort } = info()
  for (const [result, why, note] of [[null, say('model.pi_unread'), ''], [noEffort, '', say('model.pi_old_extension')]]) {
    const { choices, reason } = await ask(result, OLD_ASN)
    assert.equal(reason, why)
    const s = pickSections(choices, startPick(choices))
    assert.deepEqual([nowText(choices), s.map(x => x.key), s[0].note], ['anthropic claude-sonnet-5', ['model', 'version'], note], effort)
  }
  assert.match(nowText((await ask(info({ effort: null }))).choices), /讀不到思考強度/)
  assert.equal((await ask(info())).choices.modelNote, '')
})

test('#6999 視窗剛關掉或查詢沒回來：寫現在讀不到，不叫人更新；模型照樣可以換', async () => {
  for (const detail of ['', '找不到這個視窗']) {
    const st = await createPiSwitcher({ api: { ...answers(null, [], detail), piModels: async () => RAW }, selfNode: 'P', run: fast }).query(friend)
    const s = pickSections(st.choices, startPick(st.choices))
    assert.deepEqual([st.state, st.reason, s.map(x => x.key), s[0].note], ['ready', say('model.pi_unread'), ['model', 'version'], ''], detail)
  }
})

async function open(api, f = friend) {
  const m = mountComponent(AsnModelPicker, { friend: f, switcher: createPiSwitcher({ api, selfNode: 'P', run: fast }) })
  const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
  await settle()
  const all = sel => [...m.document.body.querySelectorAll(sel)]
  return { m, all, settle, go: () => all('.asn-actions button').find(b => b.textContent.trim() === '切換'), press: async el => { await m.trigger(el, 'click'); await settle() } }
}

test('#6999 對話框：選提供者、模型、思考強度，按一次一起送', async () => {
  const d = await open({ ...answers(info()), piModels: async () => RAW })
  try {
    const pick = (key, value) => d.press(d.all(`[data-pick="${key}"] button`).find(b => b.getAttribute('data-value') === value))
    await pick('model', 'minimax')
    await pick('version', 'MiniMax-M3.1-Flash')
    assert.match(d.m.document.body.textContent, /換成 minimax MiniMax-M3\.1-Flash，思考強度：中/)
    await pick('effort', 'max')
    assert.match(d.m.document.body.textContent, /換成 minimax MiniMax-M3\.1-Flash，思考強度：最高/)
    assert.match(d.m.document.body.textContent, /視窗不會關，對話保留/)
    await d.press(d.go())
    assert.deepEqual(d.m.emitted('run'), [[{ op: 'model', input: { model: 'minimax/MiniMax-M3.1-Flash', effort: 'max' } }]])
  } finally { d.m.unmount() }
})

test('#6999 對話框：讀不到清單就讓他照 pi 裡的名稱輸入，格式不對不能送；按「再查一次」會重讀', async () => {
  const lists = [null, RAW]
  const d = await open({ ...answers(info()), piModels: async () => { const l = lists.shift(); if (!l) throw new Error('no pi'); return l } })
  try {
    assert.ok(d.m.document.body.textContent.includes(say('model.pi_no_list')))
    const [input] = d.all('input[aria-label="模型"]')
    const type = async v => { input.value = v; await d.m.trigger(input, 'input'); await d.settle() }
    assert.equal(d.go().hasAttribute('disabled'), true)
    await type('a b')
    assert.ok(d.m.document.body.textContent.includes(PI_MODEL_HINT))
    assert.equal(d.go().hasAttribute('disabled'), true)
    const enter = async () => { await d.m.trigger(input, 'keydown', { key: 'Enter' }); await d.settle() }
    await enter()
    assert.deepEqual(d.m.emitted('run'), [])
    await type(' xai/grok-5 ')
    assert.equal(d.go().hasAttribute('disabled'), false)
    assert.match(d.m.document.body.textContent, /換成 xai\/grok-5/)
    await d.press(d.all('.asn-note button').find(b => b.textContent.trim() === '再查一次'))
    assert.equal(d.all('input').length, 0)
    assert.equal(d.all('[data-pick="model"] button').length, 3)
  } finally { d.m.unmount() }
})

test('#6999 走哪條路：pi 走這張的，這台與別台都是；送出的內容型號與思考強度一起', () => {
  for (const selfNode of ['P', 'Q']) assert.equal(modelRoute(friend, selfNode), 'pi')
  const s = modelSwitcherFor(friend, { selfNode: 'P', api: {} })
  assert.deepEqual(s.request({ effort: 'low' }), { op: 'model', input: { model: '', effort: 'low' } })
  const base = { node: 'P', op: 'model', partner_id: friend.partnerId }
  assert.deepEqual(buildOpRequest(friend, 'model', { model: '', effort: 'low' }), { ...base, effort: 'low' })
  assert.deepEqual(buildOpRequest(friend, 'model', { model: 'xai/grok-5', effort: 'low' }), { ...base, model: 'xai/grok-5', effort: 'low' })
  assert.deepEqual(buildOpRequest(friend, 'model', { model: '-x/gpt-6' }), { ...base, model: '' })
})

test('#6999 pi 改用別檔時，結果寫實際變成哪一檔', async () => {
  const say = async result => (await fast(answers(result), friend, 'model', { model: 'xai/grok-5', effort: 'high' }, {})).text
  assert.equal(await say({ engine: 'pi', effort: 'off' }), '已切換模型；這個型號沒有「高」這一檔思考強度，改用「關」。')
  assert.doesNotMatch(await say({ engine: 'pi', effort: 'high' }), /這個型號沒有/)
  assert.match(await say({ engine: 'pi' }), /思考強度沒換/)
})

test('#6999 #8656 pi 正在忙只是先排隊：有沒有帶思考強度都寫「已排隊」，不說已經切換', async () => {
  const queued = extra => ({ engine: 'pi', queued: true, model: 'grok-5', provider: 'xai', ...extra })
  for (const tells of [false, true]) {
    const wait = say(tells ? 'partner.op_model_queued_told' : 'partner.op_model_queued')
    for (const extra of [{}, { effort: 'high' }]) {
      const result = queued({ ...extra, tells_failure: tells })
      assert.equal(opProgressView({ status: 'ok', result }, { op: 'model' }).text, wait)
      assert.equal((await fast(answers(result), friend, 'model', { model: 'xai/grok-5', effort: 'high' }, {})).text, wait)
    }
  }
})

test('#6999 只換思考強度：電腦端照樣回報目前的模型，畫面不寫「已切換模型」', async () => {
  const only = async effort => (await fast(answers({ engine: 'pi', model: 'grok-5', provider: 'xai', effort }), friend, 'model', { model: '', effort: 'max' }, {})).text
  assert.equal(await only('max'), say('partner.op_effort_done'))
  assert.equal(await only('high'), '這個型號沒有「最高」這一檔思考強度，改用「高」。')
  assert.equal(await only(undefined), say('partner.op_effort_too_old'))
})
