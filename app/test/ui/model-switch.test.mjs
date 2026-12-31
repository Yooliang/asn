import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLAUDE_ALIAS_MODELS as CLAUDE_MODELS } from '../../ui/lib/launch/model-catalog.mjs'
import { MODEL_QUERY_TIMEOUT_MS, createModelSwitcher, modelRecord, modelRoute, modelSwitchBlock, resultView, submitSwitch, switchState } from '../../ui/lib/launch/model-switch.mjs'
import fs from 'node:fs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'
const readUi = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const PID = 'p_0123456789abcdef0123'

test('模型清單：Claude 別名 Fable／Opus／Sonnet（取自 claude --help）加既有的 Haiku，id 都能直接當 --model', () => {
  assert.deepEqual(CLAUDE_MODELS.map(m => m.id), ['fable', 'opus', 'sonnet', 'haiku'])
  for (const m of CLAUDE_MODELS) assert.match(m.id, /^[a-z]+$/)
})

test('誰會出現「切換模型」：只有本機的 Claude 視窗', () => {
  const ok = { node: 'H' }
  assert.equal(modelSwitchBlock(ok, { selfNode: 'H', engine: 'claude' }), '')
  assert.notEqual(modelSwitchBlock({ node: 'W' }, { selfNode: 'H', engine: 'claude' }), '', '別台設備')
  assert.notEqual(modelSwitchBlock(ok, { selfNode: 'H', engine: 'codex' }), '')
  assert.notEqual(modelSwitchBlock({ node: 'H', engine: 'acp' }, { selfNode: 'H', engine: 'claude' }), '', '雲端代理')
  assert.notEqual(modelSwitchBlock({ node: 'H', pending: true }, { selfNode: 'H', engine: 'claude' }), '')
  assert.notEqual(modelSwitchBlock(null, { selfNode: 'H', engine: 'claude' }), '')
})

test('查詢結果：閒置可切；忙碌看得到選項但寫原因；查不到就是 none', () => {
  const idle = switchState({ ok: true, canSwitch: true, idle: true, model: 'opus' })
  assert.deepEqual([idle.state, idle.reason, idle.choices.now.model], ['ready', '', 'opus'])
  const busy = switchState({ ok: true, canSwitch: true, idle: false, model: 'haiku' })
  assert.deepEqual([busy.state, busy.choices.now.model], ['busy', 'haiku'])
  assert.match(busy.reason, /閒置/)
  for (const q of [null, { ok: false }, { ok: true, canSwitch: false, reason: '找不到這個夥伴的 Claude 視窗' }]) {
    const n = switchState(q)
    assert.deepEqual([n.state, n.choices], ['none', null])
    assert.ok(n.reason)
  }
})

test('結果整理：成功一句話；失敗帶原因與手動指令', () => {
  assert.deepEqual(resultView({ ok: true }, 'Sonnet'), { ok: true, message: '已切換為 Sonnet', manual: '' })
  const f = resultView({ ok: false, reason: '原視窗沒有關掉', manual: "Set-Location -LiteralPath 'D:\\x'; & 'claude'", closed: false })
  assert.equal(f.ok, false)
  assert.equal(f.message, '原視窗沒有關掉')
  assert.match(f.manual, /Set-Location/)
  assert.equal(resultView(null).message, '切換失敗')
})

test('控制器：查詢→執行；執行時帶的是查詢回來的 pid 與 sessionId', async () => {
  const calls = []
  const transport = {
    modelSwitchQuery: async req => { calls.push(['q', req]); return { ok: true, canSwitch: true, idle: true, model: 'opus', pid: 220, sessionId: 'sid-1' } },
    modelSwitchRun: async req => { calls.push(['r', req]); return { ok: true, newPid: 500 } },
  }
  const sw = createModelSwitcher({ transport })
  const st = await sw.query({ partnerId: PID })
  assert.equal(st.state, 'ready')
  const r = await sw.run(st, { model: 'sonnet', label: 'Sonnet' })
  assert.deepEqual(r, { ok: true, message: '已切換為 Sonnet', manual: '' })
  assert.deepEqual(calls, [['q', { partner_id: PID }], ['r', { partner_id: PID, pid: 220, sessionId: 'sid-1', model: 'sonnet' }]])
  await sw.run(st, { effort: 'high' })
  assert.deepEqual(calls.at(-1), ['r', { partner_id: PID, pid: 220, sessionId: 'sid-1', effort: 'high' }], '只改思考強度時不帶模型')
})

test('控制器：查詢出錯或逾時＝切不了；沒有查詢資料或沒有要改的就不執行', async () => {
  const boom = createModelSwitcher({ transport: { modelSwitchQuery: async () => { throw new Error('x') } } })
  assert.equal((await boom.query({ partnerId: PID })).state, 'none')
  assert.ok(MODEL_QUERY_TIMEOUT_MS > 0 && MODEL_QUERY_TIMEOUT_MS < 10000)
  let ran = 0
  const sw = createModelSwitcher({ transport: { modelSwitchRun: async () => { ran++; return { ok: true } } } })
  assert.equal((await sw.run({ partnerId: PID, raw: null }, { model: 'sonnet' })).ok, false)
  assert.equal((await sw.run({ partnerId: PID, raw: { pid: 1, sessionId: 's' } }, {})).ok, false)
  assert.equal(ran, 0)
})

test('控制器：執行拋錯＝失敗並帶原因', async () => {
  const sw = createModelSwitcher({ transport: { modelSwitchRun: async () => { throw new Error('操作逾時') } } })
  const r = await sw.run({ partnerId: PID, raw: { pid: 1, sessionId: 's' } }, { model: 'haiku' })
  assert.equal(r.ok, false)
  assert.equal(r.message, '操作逾時')
})

test('接線：前端 transport、Rust 指令註冊、名單右鍵選單都有', () => {
  const lib = srcModule('lib.rs')
  assert.match(lib, /async fn model_switch_query/)
  assert.match(lib, /async fn model_switch_run/)
  assert.match(lib, /generate_handler!\[[^\]]*model_switch_query, model_switch_run/s)
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /from '\.\.\/\.\.\/lib\/launch\/model-switchers\.mjs'/)
  assert.match(js, /app\.component\('asn-model-picker', AsnModelPicker\)/)
})

test('#2036 本機切換模型留記錄：成功與失敗各一行，形狀和夥伴操作執行器的記錄相同', () => {
  assert.deepEqual(modelRecord('小書', { ok: true, message: '已切換為 Sonnet' }),
    { op: 'model', text: '小書：已切換為 Sonnet', tone: 'ok', key: 'op', look: 'event' })
  assert.deepEqual(modelRecord('小書', { ok: false, message: '原視窗沒有關掉' }),
    { op: 'model', text: '小書：沒有成功：原視窗沒有關掉', tone: 'fail', key: 'op', look: 'event' })
  assert.equal(modelRecord('', null).text, '沒有成功：切換失敗')
})

test('#2036 submitSwitch 只在真的送出過才留記錄：忙碌或已完成再按不重複留', async () => {
  const got = []
  const dlg = { busy: false, done: '', error: '', manual: '' }
  await submitSwitch(dlg, async () => ({ ok: true, message: '已切換為 Sonnet', manual: '' }), r => got.push(r))
  assert.equal(dlg.done, '已切換為 Sonnet')
  assert.equal(got.length, 1)
  await submitSwitch(dlg, async () => ({ ok: true, message: 'x', manual: '' }), r => got.push(r))
  assert.equal(got.length, 1, '已完成再按不重複留')
  const fail = { busy: false, done: '', error: '', manual: '' }
  await submitSwitch(fail, async () => ({ ok: false, message: '不行', manual: 'cmd' }), r => got.push(r))
  assert.equal(fail.error, '不行')
  assert.equal(got.length, 2, '失敗也留一行')
})

test('#2036 接線：本機切換模型兩條路（名單、對話功能列）都留記錄，成功後對話區重查終端狀態', () => {
  assert.match(readUi('pages/list/list.html'), /<asn-model-picker [^>]*@record="onModelRecord"/)
  assert.match(readUi('pages/list/buddy-menu.mjs'), /if \(e\.friendId && !isRoomChat\(e\.friendId\)\) core\.addBarRecord\(e\.friendId, e\.text, undefined, e\.look\)/)
  assert.match(readUi('lib/chat/actionbar.mjs'), /<asn-model-picker [^>]*@record="\$emit\('op-record', \$event\)"/)
  const pane = readUi('lib/chat/chatpane/pane-term.mjs')
  assert.match(pane, /if \(e\?\.op === 'model' && e\?\.tone === 'ok' && \(!e\.friendId \|\| e\.friendId === props\.friend\?\.id\)\) reprobeTerm\(\)/)
  assert.match(pane, /createReprobe\(\{ probe: \(\) => probeTerm\(\) \}\)/)
  assert.match(pane, /reprobeTerm = \(\) => reprobe\.start\(\)/)
  assert.match(pane, /watch\(\(\) => props\.friend\?\.id, \(\) => reprobe\.stop\(\)\)/)
  assert.match(pane, /onBeforeUnmount\(\(\) => reprobe\.stop\(\)\)/)
})
