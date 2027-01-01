import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { CLAUDE_ALIASES } from '../../ui/lib/launch/remote-models.mjs'
import { CLAUDE_MODELS, PICK_TEXT, claudeChoices, claudeNow, nowText, pickChange, pickModel, pickSections, pickText, startPick } from '../../ui/lib/launch/model-choices.mjs'
import { AsnModelPicker, pickColumns } from '../../ui/lib/launch/model-picker.mjs'
import { createModelSwitcher } from '../../ui/lib/launch/model-switch.mjs'

const PID = 'p_0123456789abcdef0123'
const answer = over => ({ ok: true, canSwitch: true, idle: true, viaPlugin: true, model: 'claude-opus-5-5', effort: 'medium', pid: 220, sessionId: 'sid-1', ...over })
const friend = { id: `P/${PID}`, partnerId: PID, node: 'P', agent: '網站夥伴', nick: '網站夥伴', engine: 'claude', status: 'idle' }

test('#6994 Claude 的清單：每個別名都有版本，最新那版送別名、舊版送全名', () => {
  assert.deepEqual(CLAUDE_MODELS.map(m => m.id), [...CLAUDE_ALIASES])
  for (const m of CLAUDE_MODELS) {
    assert.ok(m.versions.length, m.id)
    assert.equal(m.versions[0].send, m.id)
    for (const v of m.versions.slice(1)) assert.deepEqual(claudeNow(v.send), { model: m.id, version: v.label, name: '' }, v.send)
  }
})

test('#6994 認目前用的模型：別名算最新那版；全名、日期、[1m] 都認得；不在清單的照原文', () => {
  const opus = CLAUDE_MODELS.find(m => m.id === 'opus')
  assert.deepEqual(claudeNow('opus'), { model: 'opus', version: opus.versions[0].label, name: '' })
  assert.deepEqual(claudeNow('Opus[1m]'), claudeNow('opus'))
  assert.deepEqual(claudeNow('claude-opus-5-5[1m]'), { model: 'opus', version: '5.5', name: '' })
  assert.deepEqual(claudeNow('claude-opus-5-5-20260901'), { model: 'opus', version: '5.5', name: '' })
  assert.deepEqual(claudeNow('claude-sonnet-5'), { model: 'sonnet', version: '5', name: '' })
  assert.deepEqual(claudeNow('claude-opus-4-5'), { model: 'opus', version: '', name: 'claude-opus-4-5' })
  assert.deepEqual(claudeNow('my-custom'), { model: '', version: '', name: 'my-custom' })
  for (const none of [null, undefined, '']) assert.deepEqual(claudeNow(none), { model: '', version: '', name: '' })
})

test('#6994 目前那一行：讀不到就寫讀不到，不拿別的頂替', () => {
  const line = over => nowText(claudeChoices(answer(over)))
  assert.equal(line(), 'Opus 5.5，思考強度：中')
  assert.equal(line({ effort: null }), `Opus 5.5（${PICK_TEXT.noEffort}）`)
  assert.equal(line({ effort: 'ultra' }), `Opus 5.5（${PICK_TEXT.noEffort}）`)
  assert.equal(line({ model: null, effort: null }), PICK_TEXT.noModel)
  assert.equal(line({ model: null }), `${PICK_TEXT.noModel}，思考強度：中`)
  assert.equal(line({ model: 'claude-opus-4-5' }), 'claude-opus-4-5，思考強度：中')
})

test('#6994 只送有變的：一樣就不送；只改強度不送模型；換模型時連選好的強度一起送；讀不到又沒選就不送強度', () => {
  const c = claudeChoices(answer()), start = startPick(c)
  assert.deepEqual(pickChange(c, start), {})
  assert.deepEqual(pickChange(c, { ...start, effort: 'high' }), { effort: 'high' })
  assert.deepEqual(pickChange(c, { ...start, version: '5.6' }), { model: 'opus', effort: 'medium' })
  assert.deepEqual(pickChange(c, { ...start, version: '5' }), { model: 'claude-opus-5', effort: 'medium' })
  const sonnet = pickModel(c, start, 'sonnet')
  assert.deepEqual(pickChange(c, sonnet), { model: 'sonnet', effort: 'medium' })
  assert.deepEqual(pickModel(c, sonnet, 'opus'), start, '點回目前的模型，版本回到目前那一版')
  const blind = claudeChoices(answer({ effort: null }))
  assert.deepEqual(pickChange(blind, startPick(blind)), {})
  assert.deepEqual(pickChange(blind, { ...startPick(blind), version: '5.6' }), { model: 'opus' })
  const old = claudeChoices(answer({ model: 'claude-opus-4-5' }))
  assert.deepEqual(pickChange(old, { ...startPick(old), effort: 'max' }), { effort: 'max' }, '用的是不在清單的版本，只改強度時不動模型')
  assert.deepEqual(pickChange(old, { ...startPick(old), version: '5.6' }), { model: 'opus', effort: 'medium' })
})

test('#6994 三段的標記：目前的標「目前」，換到別的模型時最新那版標「最新」', () => {
  const c = claudeChoices(answer())
  const tags = (sel, key) => Object.fromEntries(pickSections(c, sel).find(s => s.key === key).items.filter(i => i.tag).map(i => [i.id, i.tag]))
  assert.deepEqual(tags(startPick(c), 'model'), { opus: '目前' })
  assert.deepEqual(tags(startPick(c), 'version'), { 5.6: '最新', 5.5: '目前' })
  assert.deepEqual(tags(pickModel(c, startPick(c), 'sonnet'), 'version'), { 5.6: '最新' })
  assert.deepEqual(tags(pickModel(c, startPick(c), 'haiku'), 'version'), {}, '只有一版就不用標最新')
})

test('#6994 沒有版本或思考強度的廠牌，那一段不出現；沒有思考強度也不寫讀不到', () => {
  const c = { models: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], now: { model: 'a', version: '', name: '', effort: '' }, effect: '', busy: '' }
  assert.deepEqual(pickSections(c, startPick(c)).map(s => s.key), ['model'])
  assert.equal(nowText(c), 'A')
  assert.deepEqual(pickChange(c, pickModel(c, startPick(c), 'b')), { model: 'b' })
  assert.equal(pickText(c, pickModel(c, startPick(c), 'b')), 'B')
})

test('#6994 換到的模型沒有原本那一檔強度，選最接近的較低一檔；全都比較高就選最低的', () => {
  const c = { models: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B', efforts: [{ id: 'low', label: '低' }] }], efforts: [{ id: 'low', label: '低' }, { id: 'max', label: '最高' }], now: { model: 'a', version: '', name: '', effort: 'max' } }
  assert.deepEqual(pickChange(c, pickModel(c, startPick(c), 'b')), { model: 'b', effort: 'low' })
  const high = { ...c, models: [c.models[0], { id: 'b', label: 'B', efforts: [{ id: 'high', label: '高' }] }], now: { ...c.now, effort: 'low' } }
  assert.deepEqual(pickChange(high, pickModel(high, startPick(high), 'b')), { model: 'b', effort: 'high' })
})

test('#6994 一列放幾個：強度排一列、版本三個、四個模型電腦四個手機兩個、名字長的一個一列', () => {
  const section = (key, n, label = 'x') => ({ key, items: Array.from({ length: n }, () => ({ label })) })
  assert.equal(pickColumns(section('effort', 5), 'stack'), 5)
  assert.equal(pickColumns(section('version', 2), 'split'), 3)
  assert.deepEqual([pickColumns(section('model', 4), 'split'), pickColumns(section('model', 4), 'stack')], [4, 2])
  assert.equal(pickColumns(section('model', 5), 'split'), 3)
  assert.equal(pickColumns(section('model', 4, 'anthropic · claude-opus-5-5'), 'split'), 1)
})

test('#6960 手機一列放幾個：名字連同「目前」放不進三個的，改成兩個一列', () => {
  const section = (...items) => ({ key: 'model', items: items.map(([label, tag = '']) => ({ label, tag })) })
  const providers = section(['anthropic', '目前'], ['openai-codex'])
  assert.deepEqual([pickColumns(providers, 'stack'), pickColumns(providers, 'split')], [2, 3])
  assert.equal(pickColumns(section(['sonnet5', '目前'], ['x']), 'stack'), 2)
  assert.equal(pickColumns(section(['5.6', '最新'], ['5.5', '目前'], ['5']), 'stack'), 3)
  assert.equal(pickColumns(section(['5.6', 'Latest'], ['5.5', 'Current'], ['5']), 'stack'), 2, '英文的標籤比較長')
})

async function open(query, { run = async () => ({ ok: true }), layout = 'split' } = {}) {
  const sent = []
  const transport = { modelSwitchQuery: async req => { sent.push(['query', req]); return typeof query === 'function' ? query(sent.length) : query }, modelSwitchRun: async req => { sent.push(['run', req]); return run(req) } }
  const noted = []
  const m = mountComponent(AsnModelPicker, { friend, switcher: createModelSwitcher({ transport }), layout, onRecord: r => noted.push(r) })
  const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
  await settle()
  const body = m.document.body
  const chips = key => [...body.querySelectorAll(`[data-pick="${key}"] button`)]
  const on = key => chips(key).filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.getAttribute('data-value'))
  const press = async el => { await m.trigger(el, 'click'); await settle() }
  const actions = () => [...body.querySelectorAll('.asn-actions button')]
  const action = label => actions().find(b => b.textContent.trim() === label)
  return { m, body, sent, noted, chips, on, press, settle, actions, action, pick: (key, id) => press(chips(key).find(b => b.getAttribute('data-value') === id)), text: () => body.textContent, runs: () => sent.filter(([k]) => k === 'run').map(([, req]) => req) }
}
const using = (query, opts, run) => async () => { const d = await open(query, opts); try { await run(d) } finally { d.m.unmount() } }

test('#6994 對話框：停在目前用的那一個，跟目前一樣時「切換」不能按', using(answer(), {}, async d => {
  assert.equal(d.body.querySelector('.dlg h3').textContent, '切換模型')
  assert.match(d.text(), /網站夥伴，目前是\s*Opus 5\.5，思考強度：中/)
  assert.deepEqual(['model', 'version', 'effort'].map(d.on), [['opus'], ['5.5'], ['medium']])
  assert.ok(d.text().includes(PICK_TEXT.same))
  assert.equal(d.action('切換').disabled, true)
  await d.pick('effort', 'high')
  assert.equal(d.action('切換').disabled, false)
  await d.pick('effort', 'medium')
  assert.equal(d.action('切換').disabled, true, '選回來又不能按')
}))

test('#6994 對話框：選好之後先講換成什麼、會發生什麼，按「切換」一次送出模型和強度', using(answer(), {}, async d => {
  await d.pick('version', '5.6')
  await d.pick('effort', 'high')
  assert.ok(d.text().includes('換成 Opus 5.6，思考強度：高'))
  assert.ok(d.text().includes('不會關掉視窗'))
  assert.equal(d.runs().length, 0, '還沒按切換不能送')
  await d.press(d.action('切換'))
  assert.deepEqual(d.runs(), [{ partner_id: PID, pid: 220, sessionId: 'sid-1', model: 'opus', effort: 'high' }])
  assert.ok(d.text().includes('已切換為 Opus 5.6，思考強度：高'))
  assert.deepEqual(d.actions().map(b => b.textContent.trim()), ['關閉'])
  assert.deepEqual(d.noted, [{ friendId: friend.id, op: 'model', text: '網站夥伴：已切換為 Opus 5.6，思考強度：高', tone: 'ok', key: 'op', look: 'event' }])
}))

test('#6994 對話框：切換中只送一次，選項收起來、關不掉，講好這次會不會關窗', async () => {
  for (const [viaPlugin, says, never] of [[true, '不會關掉視窗', '舊視窗關掉'], [false, '舊視窗關掉', '不會關掉視窗']]) {
    let release
    const d = await open(answer({ viaPlugin }), { run: () => new Promise(done => { release = done }) })
    try {
      await d.pick('model', 'sonnet')
      const go = d.action('切換')
      await d.press(go)
      await d.press(go)
      assert.equal(d.runs().length, 1)
      assert.ok(d.body.querySelector('.asn-status.k-busy').textContent.includes(says))
      assert.ok(!d.text().includes(never))
      assert.equal(d.chips('model').length, 0)
      assert.ok(d.actions().every(b => b.disabled))
      await d.press(d.body.querySelector('.dlg-x'))
      assert.equal(d.m.emitted('close').length, 0)
      assert.deepEqual(d.m.emitted('busy'), [[true]])
      release({ ok: true })
      await d.settle()
      assert.deepEqual(d.m.emitted('busy'), [[true], [false]])
      await d.press(d.action('關閉'))
      assert.equal(d.m.emitted('close').length, 1)
    } finally { d.m.unmount() }
  }
})

test('#6994 對話框：沒有外掛時講會關掉視窗；自己開的視窗多一句分頁會留下', async () => {
  for (const [ownWindow, has] of [[false, false], [true, true]]) {
    const d = await open(answer({ viaPlugin: false, ownWindow }))
    try {
      await d.pick('model', 'sonnet')
      const next = d.body.querySelector('.mp-next').textContent
      assert.match(next, /會關掉原本的視窗.*正在打的字會不見.*對話會接續/)
      assert.equal(next.includes('分頁會留下'), has)
    } finally { d.m.unmount() }
  }
})

test('#6994 對話框：失敗寫原因、可以複製手動指令，照樣留一行記錄', using(answer(), { run: async () => ({ ok: false, stage: 'effort', reason: '模型換好了，思考強度沒有換成', manual: 'claude --resume x' }) }, async d => {
  await d.pick('effort', 'max')
  await d.press(d.action('切換'))
  assert.equal(d.body.querySelector('.asn-status.k-fail').textContent.trim(), '模型換好了，思考強度沒有換成')
  assert.equal(d.body.querySelector('textarea.model-manual').value, 'claude --resume x')
  assert.deepEqual(d.actions().map(b => b.textContent.trim()), ['複製指令', '關閉'])
  assert.equal(d.noted[0].tone, 'fail')
}))

test('#6994 對話框：對話進行中看得到選項但不能切，按「再查一次」會重讀', using(n => answer(n === 1 ? { idle: false, reason: '對話進行中，等它閒置再切換' } : {}), {}, async d => {
  assert.match(d.text(), /對話進行中，等它閒置再切換/)
  await d.pick('model', 'sonnet')
  assert.equal(d.action('切換').disabled, true)
  await d.press([...d.body.querySelectorAll('.asn-note button')].find(b => b.textContent.trim() === '再查一次'))
  assert.equal(d.sent.length, 2)
  assert.doesNotMatch(d.text(), /對話進行中/)
  await d.pick('model', 'sonnet')
  assert.equal(d.action('切換').disabled, false)
}))

test('#6994 對話框：查不到可切的視窗時寫原因、不列選項、沒有切換鈕', using({ ok: true, canSwitch: false, reason: '找不到這個夥伴的 Claude 視窗' }, {}, async d => {
  assert.match(d.text(), /找不到這個夥伴的 Claude 視窗/)
  assert.equal(d.body.querySelectorAll('[data-pick]').length, 0)
  assert.deepEqual(d.actions().map(b => b.textContent.trim()), ['關閉'])
}))

test('#6994 窄版是底部抽屜：同一套內容，有可見標題', using(answer(), { layout: 'stack' }, async d => {
  const sheet = d.body.querySelector('.m-ops.sheet > .m-ops-panel.m-body')
  assert.ok(sheet)
  assert.equal(sheet.querySelector('h2.m-ops-h').textContent, '切換模型')
  assert.deepEqual([...sheet.querySelectorAll('[data-pick]')].map(s => s.getAttribute('data-pick')), ['model', 'version', 'effort'])
  assert.ok(!d.body.querySelector('.dlg'))
}))
