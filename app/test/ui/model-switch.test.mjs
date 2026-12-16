import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLAUDE_ALIAS_MODELS as CLAUDE_MODELS } from '../../ui/lib/launch/model-catalog.mjs'
import { MODEL_QUERY_TIMEOUT_MS, MODEL_SWITCHING_PLUGIN_TEXT, MODEL_SWITCHING_TEXT, canOfferModelSwitch, confirmText, createModelSwitcher, currentModelLabel, modelFamily, modelMenuState, modelRecord, resultView, submitSwitch } from '../../ui/lib/launch/model-switch.mjs'
import fs from 'node:fs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'
const readUi = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const PID = 'p_0123456789abcdef0123'

test('模型清單：Claude 別名 Fable／Opus／Sonnet（取自 claude --help）加既有的 Haiku，id 都能直接當 --model', () => {
  assert.deepEqual(CLAUDE_MODELS.map(m => m.id), ['fable', 'opus', 'sonnet', 'haiku'])
  for (const m of CLAUDE_MODELS) assert.match(m.id, /^[a-z]+$/)
})

test('比對目前模型：別名、完整名稱、後綴都認得，認不得回 null', () => {
  assert.equal(modelFamily('opus'), 'opus')
  assert.equal(modelFamily('claude-sonnet-4-5'), 'sonnet')
  assert.equal(modelFamily('Fable[1m]'), 'fable')
  assert.equal(modelFamily('Haiku[1m]'), 'haiku')
  assert.equal(modelFamily('gpt-5'), null)
  assert.equal(modelFamily('gpt-5'), null)
  assert.equal(modelFamily(undefined), null)
})

test('目前模型的顯示：沒指定＝預設', () => {
  assert.equal(currentModelLabel(undefined), '預設')
  assert.equal(currentModelLabel(null), '預設')
  assert.equal(currentModelLabel(''), '預設')
  assert.equal(currentModelLabel('claude-opus-4-5'), 'Opus')
  assert.equal(currentModelLabel('my-custom'), 'my-custom')
})

test('誰會出現「切換模型」：只有本機的 Claude 視窗', () => {
  const ok = { node: 'H' }
  assert.equal(canOfferModelSwitch(ok, { selfNode: 'H', engine: 'claude' }), true)
  assert.equal(canOfferModelSwitch({ node: 'W' }, { selfNode: 'H', engine: 'claude' }), false, '別台設備')
  assert.equal(canOfferModelSwitch(ok, { selfNode: 'H', engine: 'codex' }), false)
  assert.equal(canOfferModelSwitch({ node: 'H', engine: 'acp' }, { selfNode: 'H', engine: 'claude' }), false, '雲端代理')
  assert.equal(canOfferModelSwitch({ node: 'H', pending: true }, { selfNode: 'H', engine: 'claude' }), false)
  assert.equal(canOfferModelSwitch(null, { selfNode: 'H', engine: 'claude' }), false)
})

test('選單狀態：閒置可選且目前那項打勾；忙碌全部停用並說明；查不到就是 none', () => {
  const idle = modelMenuState({ ok: true, canSwitch: true, idle: true, model: 'opus' })
  assert.equal(idle.state, 'ready')
  assert.equal(idle.current, 'Opus')
  assert.deepEqual(idle.items.map(i => [i.id, i.checked, i.disabled]), [['fable', false, false], ['opus', true, false], ['sonnet', false, false], ['haiku', false, false]])

  const noModel = modelMenuState({ ok: true, canSwitch: true, idle: true })
  assert.equal(noModel.current, '預設')
  assert.ok(noModel.items.every(i => !i.checked), '沒指定模型時沒有任何一項打勾')

  const busy = modelMenuState({ ok: true, canSwitch: true, idle: false, model: 'haiku', reason: '對話進行中，等它閒置再切換' })
  assert.equal(busy.state, 'busy')
  assert.ok(busy.items.every(i => i.disabled))
  assert.match(busy.reason, /閒置/)
  assert.equal(busy.items.find(i => i.id === 'haiku').checked, true)

  for (const q of [null, { ok: false }, { ok: true, canSwitch: false, reason: '找不到這個夥伴的 Claude 視窗' }]) {
    const n = modelMenuState(q)
    assert.equal(n.state, 'none')
    assert.deepEqual(n.items, [])
    assert.ok(n.reason)
  }
})

test('確認文字：講清楚會關掉原視窗、正在打的字會不見、對話接續', () => {
  const t = confirmText('擁有者', 'Opus', 'Sonnet')
  assert.match(t.lead, /擁有者.*Opus.*Sonnet/)
  const all = t.points.join('\n')
  assert.match(all, /關掉原本的視窗/)
  assert.match(all, /正在打的字會不見/)
  assert.match(all, /對話內容會接續/)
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
  const st = await sw.query(PID)
  assert.equal(st.state, 'ready')
  const r = await sw.run(st, 'sonnet')
  assert.deepEqual(r, { ok: true, message: '已切換為 Sonnet', manual: '' })
  assert.deepEqual(calls, [['q', { partner_id: PID }], ['r', { partner_id: PID, pid: 220, sessionId: 'sid-1', model: 'sonnet' }]])
})

test('控制器：查詢出錯或逾時＝切不了；沒有查詢資料或模型不在清單就不執行', async () => {
  const boom = createModelSwitcher({ transport: { modelSwitchQuery: async () => { throw new Error('x') } } })
  assert.equal((await boom.query(PID)).state, 'none')
  assert.ok(MODEL_QUERY_TIMEOUT_MS > 0 && MODEL_QUERY_TIMEOUT_MS < 10000)
  let ran = 0
  const sw = createModelSwitcher({ transport: { modelSwitchRun: async () => { ran++; return { ok: true } } } })
  assert.equal((await sw.run({ partnerId: PID, raw: null }, 'sonnet')).ok, false)
  assert.equal((await sw.run({ partnerId: PID, raw: { pid: 1, sessionId: 's' } }, 'gpt')).ok, false)
  assert.equal(ran, 0)
})

test('控制器：執行拋錯＝失敗並帶原因', async () => {
  const sw = createModelSwitcher({ transport: { modelSwitchRun: async () => { throw new Error('操作逾時') } } })
  const r = await sw.run({ partnerId: PID, raw: { pid: 1, sessionId: 's' } }, 'haiku')
  assert.equal(r.ok, false)
  assert.equal(r.message, '操作逾時')
})

test('接線：前端 transport、Rust 指令註冊、名單右鍵選單都有', () => {
  const lib = srcModule('lib.rs')
  assert.match(lib, /async fn model_switch_query/)
  assert.match(lib, /async fn model_switch_run/)
  assert.match(lib, /generate_handler!\[[^\]]*model_switch_query, model_switch_run/s)
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /from '\.\.\/\.\.\/lib\/launch\/model-switch\.mjs'/)
  assert.match(js, /submitModelDlg/)
})

test('守門：要先確認才會執行（確認鈕才呼叫 run；選單點選只開確認窗）', () => {
  const js = jsSource('ui/pages/list/list.js')
  const pick = js.slice(js.indexOf('function pickBuddyModel'), js.indexOf('async function submitModelDlg'))
  assert.doesNotMatch(pick, /modelSwitcher\.run/, '點選單不能直接執行')
  assert.match(js.slice(js.indexOf('async function submitModelDlg')), /modelSwitcher\.run\(/)
})

test('確認窗：使用者自己開的視窗多一句說明終端機分頁會留下；ASN 開的不用', () => {
  const asn = confirmText('擁有者', 'Opus', 'Sonnet')
  const own = confirmText('擁有者', 'Opus', 'Sonnet', { ownWindow: true })
  assert.equal(own.points.length, asn.points.length + 1)
  assert.match(own.points.at(-1), /你自己開的視窗.*分頁會留下/)
  assert.ok(!asn.points.some(x => x.includes('你自己開的')))
  assert.ok(!/node|pid|[A-Z]{2,}\d/i.test(own.points.join('')), '不顯示節點代號')
})

test('#4126 有外掛不關窗：確認框不說關窗；切換後目前模型照查詢結果顯示', () => {
  const t = confirmText('擁有者', 'Sonnet', 'Opus', { viaPlugin: true })
  assert.ok(!t.points.some(x => x.includes('會關掉原本的視窗') || x.includes('正在打的字會不見')))
  assert.equal(t.ok, '切換')
  assert.equal(modelMenuState({ ok: true, canSwitch: true, idle: true, model: 'claude-sonnet-4-5', viaPlugin: true }).current, 'Sonnet')
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /viaPlugin: Boolean\(modelDlg\.st\?\.raw\?\.viaPlugin\)/)
})

test('#4126 切換中的進度文字跟著確認框走：有外掛不說關窗，沒外掛照舊說會關窗', () => {
  const plugin = confirmText('擁有者', 'Sonnet', 'Haiku', { viaPlugin: true }).busy
  assert.equal(plugin, MODEL_SWITCHING_PLUGIN_TEXT)
  assert.ok(!plugin.includes('舊視窗關掉') && !plugin.includes('新視窗'), plugin)
  assert.ok(plugin.includes('不會關掉視窗'))
  for (const o of [{}, { ownWindow: true }]) assert.equal(confirmText('擁有者', 'Sonnet', 'Haiku', o).busy, MODEL_SWITCHING_TEXT)
  assert.match(MODEL_SWITCHING_TEXT, /舊視窗關掉/)
})

test('列表右鍵把後端的 ownWindow 傳進確認窗', () => {
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /confirmText\(modelDlg\.name[^\n]*ownWindow: Boolean\(modelDlg\.st\?\.raw\?\.ownWindow\)/)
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

test('#2036 接線：本機切換模型兩條路（名單右鍵、對話功能列）都留記錄，成功後對話區重查終端狀態', () => {
  assert.match(readUi('pages/list/buddy-menu.mjs'), /const \{ friendId, name, st \} = modelDlg[\s\S]*?core\.addBarRecord\(friendId, modelRecord\(name, r\)\.text, undefined, 'event'\)/)
  assert.match(readUi('lib/chat/actionbar.mjs'), /const friendId = props\.friend\?\.id, friendName = name\.value[\s\S]*?emit\('op-record', \{ friendId, \.\.\.modelRecord\(friendName, r\) \}\)/)
  assert.match(readUi('lib/chat/chatpane/pane-term.mjs'), /if \(e\?\.op === 'model' && e\?\.tone === 'ok' && \(!e\.friendId \|\| e\.friendId === props\.friend\?\.id\)\) reprobeTerm\(\)/)
  assert.match(readUi('lib/chat/chatpane/pane-term.mjs'), /createReprobe\(\{ probe: \(\) => probeTerm\(\) \}\)/)
})

test('#2036 接線細節：兩條路都用送出前存好的查詢結果，記錄帶夥伴編號、群組不寫，重查換夥伴與離開畫面都停', () => {
  const bar = readUi('lib/chat/actionbar.mjs')
  assert.match(bar, /const friendId = props\.friend\?\.id, friendName = name\.value, st = model\.st, targetId = dlg\.target\.id\n\s*await submitSwitch\(dlg, \(\) => switcher\.value\.run\(st, targetId\)/)
  const menu = readUi('pages/list/buddy-menu.mjs')
  assert.match(menu, /if \(friendId && !isRoomChat\(friendId\)\) core\.addBarRecord\(friendId, modelRecord\(name, r\)\.text, undefined, 'event'\)/)
  const pane = readUi('lib/chat/chatpane/pane-term.mjs')
  assert.match(pane, /reprobeTerm = \(\) => reprobe\.start\(\)/)
  assert.match(pane, /watch\(\(\) => props\.friend\?\.id, \(\) => reprobe\.stop\(\)\)/)
  assert.match(pane, /onBeforeUnmount\(\(\) => reprobe\.stop\(\)\)/)
})

test('#4044 讀原始碼先把 CRLF 換成 LF，跨行比對在 Windows 簽出也對得上', () => {
  const bar = readUi('lib/chat/actionbar.mjs')
  assert.ok(!bar.includes('\r'), 'readUi 讀進來的內容不該帶 CR')
  assert.match(bar, /targetId = dlg\.target\.id\n\s*await submitSwitch/)
})
