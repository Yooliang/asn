import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnModelPicker } from '../../ui/lib/launch/model-picker.mjs'
import { claudeChoices, nowText, startPick } from '../../ui/lib/launch/model-choices.mjs'
import { createRemoteModelSwitcher, remoteState } from '../../ui/lib/launch/model-remote.mjs'
import { modelRoute } from '../../ui/lib/launch/model-switch.mjs'
import { modelSwitcherFor } from '../../ui/lib/launch/model-switchers.mjs'
import { buildOpRequest, opAsk, opProgressView, sameAsk } from '../../ui/lib/partner/partner-ops.mjs'
import { runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'

const PID = 'p_0123456789abcdef0123'
const friend = { id: `Q/${PID}`, partnerId: PID, node: 'Q', agent: '網站夥伴', nick: '網站夥伴', engine: 'claude', status: 'idle' }
const info = over => ({ pid: 9, engine: 'claude', model: 'claude-opus-5-5', effort: 'medium', status: 'idle', opened_by: 'asn', mod_installed: true, ...over })
const oldInfo = over => { const { effort: _e, ...rest } = info(over); return rest }

const quick = { sleep: async () => {}, pollMs: 0 }
function fakeApi({ rows, fail = null }) {
  const sent = []
  return {
    sent,
    partnerOp: async req => { sent.push(req); if (fail) throw new Error(fail); return { id: 'op-1' } },
    partnerOps: async () => ({ ops: [{ id: 'op-1', ...(rows.length > 1 ? rows.shift() : rows[0]) }] }),
  }
}
const switcherOf = api => createRemoteModelSwitcher({ api, run: (a, f, op, input, h) => runPartnerOp(a, f, op, input, { ...h, ...quick }) })

test('#6995 走哪條路：這台的 Claude 走本機，別台與手機看到的走遠端，其他廠牌照舊', () => {
  assert.equal(modelRoute({ node: 'P', engine: 'claude' }, 'P'), 'local')
  assert.equal(modelRoute({ node: 'Q', engine: 'claude' }, 'P'), 'remote')
  assert.equal(modelRoute({ node: 'Q', engine: 'claude' }, ''), 'remote')
  assert.equal(modelRoute({ node: 'P', engine: 'codex' }, 'P'), '')
  assert.equal(modelSwitcherFor({ node: 'P', engine: 'codex' }, { selfNode: 'P', api: {} }), null)
})

test('#6995 目前的模型、版本、思考強度跟電腦上看到的同一份', () => {
  const far = remoteState(info()), near = claudeChoices({ model: 'claude-opus-5-5', effort: 'medium', viaPlugin: true })
  assert.deepEqual(far, { state: 'ready', reason: '', choices: near })
  assert.equal(nowText(far.choices), 'Opus 5.5，思考強度：中')
  assert.match(nowText(remoteState(info({ effort: null })).choices), /讀不到思考強度/)
})

test('#6995 那台電腦還是舊版：不列思考強度，寫明更新後才有，不寫讀不到', () => {
  const { choices, state } = remoteState(oldInfo())
  assert.equal(state, 'ready')
  assert.deepEqual(choices.efforts, [])
  assert.equal(choices.modelNote, '那台電腦的 ASN 還不能換思考強度，更新後就會出現。')
  assert.equal(nowText(choices), 'Opus 5.5')
  assert.equal(startPick(choices).effort, '')
})

test('#6995 沒有外掛就要重開：正在忙不能按切換；有外掛會排隊，忙也能按', () => {
  assert.deepEqual([remoteState(info({ mod_installed: false, status: 'busy' })).state, remoteState(info({ status: 'busy' })).state], ['busy', 'ready'])
  const own = remoteState(info({ mod_installed: false, opened_by: 'user' }))
  assert.equal(own.state, 'ready')
  assert.match(own.choices.effect, /會關掉原本的視窗.*你自己開的/)
})

test('#6995 送出的內容：有選的才帶，只換強度時不帶模型', () => {
  const head = { node: 'Q', partner_id: PID, op: 'model' }
  assert.deepEqual(buildOpRequest(friend, 'model', { model: 'opus', effort: 'high' }), { ...head, model: 'opus', effort: 'high' })
  assert.deepEqual(buildOpRequest(friend, 'model', { model: '', effort: 'max' }), { ...head, effort: 'max' })
  assert.deepEqual(buildOpRequest(friend, 'model', { model: 'opus', effort: '' }), { ...head, model: 'opus' })
})

test('#6995 前一次還在換：只有思考強度不同也算另一次，不能當成同一件', () => {
  const ask = (model, effort) => opAsk(friend, 'model', { model, effort })
  assert.equal(sameAsk(ask('opus', 'high'), ask('opus', 'high')), true)
  for (const [doing, wanted] of [[['opus', 'high'], ['opus', 'max']], [['opus', ''], ['opus', 'max']], [['opus', 'high'], ['', 'max']], [['', 'high'], ['', 'max']]]) assert.equal(sameAsk(ask(...doing), ask(...wanted)), false, `${doing} → ${wanted}`)
})

test('#6995 結果照實說：換了哪一項寫哪一項', () => {
  const said = result => opProgressView({ status: 'ok', result }, { op: 'model' }).text
  assert.equal(said({ model: 'opus', effort: 'high' }), '已切換模型與思考強度。')
  assert.equal(said({ effort: 'high' }), '已切換思考強度。')
  assert.equal(said({ model: 'opus' }), '已切換模型。')
})

test('#6960 那台電腦說好了卻沒帶資料：寫讀不到目前的模型，不能寫「詳情已取得」', async () => {
  const got = await switcherOf(fakeApi({ rows: [{ status: 'ok' }] })).query(friend)
  assert.deepEqual(got, { state: 'none', reason: '讀不到那個視窗目前的模型', choices: null })
})

test('#6995 舊後台或舊電腦只換了模型：不能說思考強度也換了', async () => {
  const api = fakeApi({ rows: [{ status: 'ok', result: { model: 'opus' } }] })
  const v = await runPartnerOp(api, friend, 'model', { model: 'opus', effort: 'high' }, quick)
  assert.match(v.text, /^已切換模型，但思考強度沒換/)
  const old = fakeApi({ rows: [{}], fail: '後台 HTTP 400 bad_model' })
  const w = await runPartnerOp(old, friend, 'model', { model: '', effort: 'high' }, quick)
  assert.equal(w.phase, 'failed')
  assert.match(w.text, /還不能換思考強度，更新後再試/)
  const typo = await runPartnerOp(old, friend, 'model', { model: 'a b', effort: 'high' }, quick)
  assert.match(typo.text, /模型名稱只能用/)
})

async function open(api) {
  const m = mountComponent(AsnModelPicker, { friend, switcher: switcherOf(api), layout: 'stack' })
  const settle = async () => { for (let i = 0; i < 12; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
  const buttons = sel => [...m.document.body.querySelectorAll(sel)]
  const press = async el => { await m.trigger(el, 'click'); await settle() }
  await settle()
  return { m, press, chip: (key, id) => buttons(`[data-pick="${key}"] button`).find(b => b.getAttribute('data-value') === id), action: label => buttons('.asn-actions button').find(b => b.textContent.trim() === label), text: () => m.document.body.textContent }
}

test('#6995 對話框：先問那台電腦，選好按切換就交給進度列並收起來', async () => {
  const api = fakeApi({ rows: [{ status: 'taken' }, { status: 'ok', result: info() }] })
  const d = await open(api)
  try {
    assert.deepEqual(api.sent, [{ node: 'Q', partner_id: PID, op: 'info' }])
    assert.match(d.text(), /網站夥伴，目前是\s*Opus 5\.5，思考強度：中/)
    await d.press(d.chip('effort', 'high'))
    await d.press(d.action('切換'))
    assert.deepEqual(d.m.emitted('run'), [[{ op: 'model', input: { model: '', effort: 'high' } }]])
    assert.equal(d.m.emitted('close').length, 1)
    assert.equal(api.sent.length, 1, '送出由進度列做，對話框自己不送')
  } finally { d.m.unmount() }
})

test('#6995 對話框：問不到就寫原因，可以再查一次', async () => {
  const api = fakeApi({ rows: [{ status: 'failed', detail: '找不到這位夥伴的視窗' }, { status: 'ok', result: info() }] })
  const d = await open(api)
  try {
    assert.match(d.text(), /找不到這位夥伴的視窗/)
    assert.doesNotMatch(d.text(), /沒有成功/)
    assert.equal(d.action('切換'), undefined)
    await d.press([...d.m.document.body.querySelectorAll('button')].find(b => b.textContent.trim() === '再查一次'))
    assert.match(d.text(), /Opus 5\.5/)
  } finally { d.m.unmount() }
})

test('#6995 接線：名單與功能列都把送出交給各自的進度列', () => {
  const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  for (const f of ['pages/list/list.html', 'lib/chat/actionbar.mjs']) assert.match(read(f), /<asn-model-picker [^>]*@run="onModelRun"/, f)
  for (const f of ['pages/list/buddy-menu.mjs', 'lib/chat/actionbar.mjs']) assert.match(read(f), /const onModelRun = opRunner\.onRun\(\(\) => modelPick\.friend\)/, f)
})
