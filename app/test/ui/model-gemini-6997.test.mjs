import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnModelPicker, pickColumns } from '../../ui/lib/launch/model-picker.mjs'
import { nowText, pickChange, pickModel, pickSections, pickText, startPick } from '../../ui/lib/launch/model-choices.mjs'
import { PENDING_INTERVAL_MS } from '../../ui/lib/launch/local-models.mjs'
import { createGeminiSwitcher, geminiChoices, geminiModels, splitCode } from '../../ui/lib/launch/model-gemini.mjs'
import { modelRoute } from '../../ui/lib/launch/model-switch.mjs'
import { modelSwitcherFor } from '../../ui/lib/launch/model-switchers.mjs'

const SAMPLE = fs.readFileSync(new URL('../../src-tauri/tests/fixtures/agy-models/sample.txt', import.meta.url), 'utf8')
  .split(/\r?\n/).filter(l => l.includes('\t')).map(l => { const [id, name] = l.split('\t'); return { id: id.trim(), name: name.trim() } })
const LIST = SAMPLE.map(({ id, name }) => ({ id, label: name }))

test('#6997 樣本每一筆都收進某個模型，不漏不重複，送出的代號跟原本逐字相同', () => {
  const models = geminiModels(LIST)
  const sent = models.flatMap(m => m.efforts.length ? m.efforts.map(e => e.send) : [m.id])
  assert.deepEqual([...sent].sort(), LIST.map(m => m.id).sort())
  assert.deepEqual(models.map(m => [m.label, m.efforts.map(e => e.id).join(' ')]), [
    ['Gemini 4 Neon', 'low medium high xhigh'], ['Gemini 4 Carbon', 'low medium high'], ['Gemini 4 Argon', 'low medium high'], ['Gemini 4 Hydrogen', 'low medium high xhigh'],
    ['Orchestrator (Neon)', ''], ['Orchestrator (Carbon)', ''], ['Orchestrator (Argon)', ''],
    ['Gemini 3.8 Flash', 'low medium high'], ['Claude Opus 5.5', 'low medium high'], ['Claude Sonnet 5.5', 'low medium high'], ['GPT-OSS 120B', ''],
  ])
})

test('#6997 代號和顯示名的檔位要對得上才拆；混了沒有檔位的那一組不收，各自照原文列', () => {
  assert.deepEqual(splitCode({ id: 'x-high', label: 'X (High)' }), { base: 'x', label: 'X', effort: 'high' })
  for (const m of [{ id: 'x-high', label: 'X (Low)' }, { id: 'x-high', label: 'X High' }, { id: 'x-high', label: 'x-high' }, { id: 'x', label: 'X (High)' }]) {
    assert.deepEqual(splitCode(m), { base: m.id, label: m.label, effort: '' }, JSON.stringify(m))
  }
  const mixed = [{ id: 'x', label: 'X' }, { id: 'x-high', label: 'X (High)' }, { id: 'x-low', label: 'X (Low)' }]
  assert.deepEqual(geminiModels(mixed), mixed.map(m => ({ ...m, efforts: [] })))
})

test('#6997 目前用的照同一張表查回來；不在清單裡就整個代號照列，沒回報就寫讀不到', () => {
  const now = code => nowText(geminiChoices(LIST, code))
  assert.equal(now('gemini-4-neon-xhigh'), 'Gemini 4 Neon，思考強度：很高')
  assert.equal(now('gemini-pro-orchestrator'), 'Orchestrator (Carbon)')
  assert.equal(now('gpt-oss-120b-medium'), 'GPT-OSS 120B')
  assert.equal(now('gemini-2-old-high'), 'gemini-2-old-high')
  assert.equal(now(null), '讀不到目前用的模型')
})

test('#6997 只送一個代號；沒改就不送；換到沒有那一檔的模型選最接近的較低一檔並寫出來', () => {
  const c = geminiChoices(LIST, 'gemini-4-neon-xhigh'), start = startPick(c)
  assert.deepEqual(pickChange(c, start), {})
  assert.deepEqual(pickChange(c, { ...start, effort: 'low' }), { model: 'gemini-4-neon-low' })
  const carbon = pickModel(c, start, 'gemini-4-carbon')
  assert.deepEqual(pickChange(c, carbon), { model: 'gemini-4-carbon-high' })
  assert.equal(pickText(c, carbon), 'Gemini 4 Carbon，思考強度：高')
  assert.match(pickSections(c, carbon).find(s => s.key === 'effort').note, /^這個模型沒有「很高」這一檔。/)
  assert.doesNotMatch(pickSections(c, pickModel(c, start, 'gemini-4-hydrogen')).find(s => s.key === 'effort').note, /沒有/)
  const plain = pickModel(c, start, 'gemini-pro-orchestrator')
  assert.deepEqual([pickChange(c, plain), pickSections(c, plain).map(s => s.key)], [{ model: 'gemini-pro-orchestrator' }, ['model']])
  assert.deepEqual(pickModel(c, plain, 'gemini-4-neon'), start, '繞一圈回來還是原本那一檔')
})

test('#6997 原本沒有檔位的換到有檔位的：先選中，不會送出不完整的代號', () => {
  const c = geminiChoices(LIST, 'gemini-pro-orchestrator')
  assert.deepEqual(pickChange(c, pickModel(c, startPick(c), 'gemini-4-argon')), { model: 'gemini-4-argon-medium' })
})

test('#6997 名字中等長的兩個一列，手機也放得下', () => {
  const items = geminiModels(LIST)
  assert.deepEqual([pickColumns({ key: 'model', items }, 'split'), pickColumns({ key: 'model', items }, 'stack')], [2, 2])
})

const friend = { id: 'P/p1', partnerId: 'p1', node: 'P', agent: 'demo', nick: 'demo', engine: 'gemini', status: 'idle', model: 'gemini-4-neon-high' }
const ok = { vendor: 'gemini', status: 'ok', models: SAMPLE }
const launchers = models => async () => ({ machines: [{ node: 'P', online: true, launcher: { models } }] })

test('#6997 走哪條路：Gemini 內建通道走這張的，Grok 照舊', () => {
  assert.equal(modelRoute(friend, 'P'), 'gemini')
  assert.equal(modelRoute({ ...friend, engine: 'grok' }, 'P'), 'op')
  assert.equal(modelSwitcherFor({ ...friend, engine: 'grok' }, { selfNode: 'P' }), null)
})

test('#6997 清單：工作者在這台就向本機讀，在別台或手機上讀那台回報的；讀不到就寫原因', async () => {
  const asked = []
  const local = { agentModels: async a => { asked.push(a); return { models: [ok] } }, launchers: async () => assert.fail('在這台不該問後台') }
  const near = await createGeminiSwitcher({ api: local, selfNode: 'P' }).query(friend)
  assert.deepEqual([near.state, near.choices.now.effort, near.reason], ['ready', 'high', ''])
  await createGeminiSwitcher({ api: local, selfNode: 'P' }).query(friend, { force: true })
  assert.deepEqual(asked, [{ vendor: 'gemini', force: false }, { vendor: 'gemini', force: true }])
  const far = await createGeminiSwitcher({ api: { agentModels: async () => assert.fail('在別台不該問本機'), launchers: launchers([ok]) }, selfNode: 'Q' }).query(friend)
  assert.deepEqual(far.choices.models, near.choices.models)
  const phone = await createGeminiSwitcher({ api: { launchers: launchers([ok]) }, selfNode: 'P' }).query(friend)
  assert.equal(phone.state, 'ready')
  const gone = await createGeminiSwitcher({ api: { launchers: launchers([{ vendor: 'gemini', status: 'unavailable', code: 'not_logged_in', models: [] }]) }, selfNode: 'Q' }).query(friend)
  assert.deepEqual([gone.state, gone.choices], ['none', null])
  assert.match(gone.reason, /Gemini 還沒登入（到那台電腦登入後再試）.*每 10 分鐘/)
  const broken = await createGeminiSwitcher({ api: { launchers: async () => { throw new Error('斷線') } }, selfNode: 'Q' }).query(friend)
  assert.match(broken.reason, /讀不到型號清單/)
})

test('#6997 還在讀就等到有結果', async () => {
  const replies = [{ vendor: 'gemini', status: 'pending', models: [] }, ok]
  const waits = []
  const { createModelLoader } = await import('../../ui/lib/launch/local-models.mjs')
  const loader = o => createModelLoader({ ...o, setTimer: f => { waits.push(f); return waits.length }, clearTimer: () => {} })
  const api = { agentModels: async () => ({ models: [replies.shift()] }) }
  const asking = createGeminiSwitcher({ api, selfNode: 'P', loader }).query(friend)
  await new Promise(done => setTimeout(done, 0))
  assert.equal(waits.length, 1)
  waits[0]()
  assert.equal((await asking).state, 'ready')
})

test('#6997 對話框：選好按切換送出原本的代號', async () => {
  const api = { agentModels: async () => ({ models: [ok] }) }
  const m = mountComponent(AsnModelPicker, { friend, switcher: modelSwitcherFor(friend, { selfNode: 'P', api }) })
  const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
  const press = async el => { await m.trigger(el, 'click'); await settle() }
  const all = sel => [...m.document.body.querySelectorAll(sel)]
  try {
    await settle()
    assert.match(m.document.body.textContent, /demo，目前是\s*Gemini 4 Neon，思考強度：高/)
    assert.equal(all('[data-pick="version"]').length, 0)
    await press(all('[data-pick="model"] button').find(b => b.getAttribute('data-value') === 'gemini-4-hydrogen'))
    await press(all('[data-pick="effort"] button').find(b => b.getAttribute('data-value') === 'xhigh'))
    assert.match(m.document.body.textContent, /短暫重開/)
    await press(all('.asn-actions button').find(b => b.textContent.trim() === '切換'))
    assert.deepEqual(m.emitted('run'), [[{ op: 'model', input: { model: 'gemini-4-hydrogen-xhigh' } }]])
  } finally { m.unmount() }
})

test('#6997 對話框：關掉就停止讀取，等待中的再問不會在關掉之後又去問', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let asked = 0
  const pending = { vendor: 'gemini', status: 'pending', models: [] }
  const m = mountComponent(AsnModelPicker, { friend, switcher: modelSwitcherFor(friend, { selfNode: 'Q', api: { launchers: async () => { asked++; return launchers([pending])() } } }) })
  const flush = async () => { for (let i = 0; i < 6; i++) { await new Promise(done => setImmediate(done)); await m.nextTick() } }
  await flush()
  assert.equal(asked, 1)
  assert.match(m.document.body.textContent, /正在查目前用的模型/)
  t.mock.timers.tick(PENDING_INTERVAL_MS)
  await flush()
  assert.equal(asked, 2, '還開著：隔一段時間再問一次')
  m.unmount()
  t.mock.timers.tick(PENDING_INTERVAL_MS * 3)
  await new Promise(done => setImmediate(done))
  assert.equal(asked, 2)
})

test('#6997 對話框：讀不到時寫原因，讀螢幕聽得到，按「再查一次」會重讀', async () => {
  const replies = [{ vendor: 'gemini', status: 'unavailable', code: 'not_logged_in', models: [] }, ok], forced = []
  const api = { agentModels: async a => { forced.push(a.force); return { models: [replies.shift()] } } }
  const m = mountComponent(AsnModelPicker, { friend, switcher: modelSwitcherFor(friend, { selfNode: 'P', api }) })
  const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
  try {
    await settle()
    const note = m.document.body.querySelector('.asn-note[role="status"]')
    assert.match(note?.textContent ?? '', /Gemini 還沒登入（登入後再試）/)
    await m.trigger(note.querySelector('button'), 'click')
    await settle()
    assert.deepEqual(forced, [false, true])
    assert.match(m.document.body.textContent, /Gemini 4 Neon，思考強度：高/)
  } finally { m.unmount() }
})
