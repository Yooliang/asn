// #2900：子代理清單、工作項目清單、切換模型（查詢與執行）這四個本機指令，後台（#2703 起）只認夥伴代號；
// 畫面只帶名字時整個失敗。這裡掛真的功能列、按真的按鈕，假後台照 Rust 請求結構的必填欄位拒收（和 Tauri 一樣）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ActionBar } from '../../ui/lib/chat/actionbar.mjs'
import { createModelSwitcher, MODEL_SWITCHING_PLUGIN_TEXT, MODEL_SWITCHING_TEXT } from '../../ui/lib/launch/model-switch.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const rust = f => fs.readFileSync(new URL(`../../src-tauri/src/launch/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
// 請求結構裡前端一定要給的欄位：serde(skip／default) 與 Option 不算；有 rename 的照改名後的
function requiredFields(file, struct) {
  const body = rust(file).split(`pub struct ${struct} {\n`)[1].split('\n}')[0]
  const out = []
  let attrs = ''
  for (const line of body.split('\n').map(s => s.trim())) {
    if (line.startsWith('//')) continue
    if (line.startsWith('#[')) { attrs += line; continue }
    const m = line.match(/^pub (\w+): (.+),$/)
    if (m && !/skip|default/.test(attrs) && !m[2].startsWith('Option<')) out.push(attrs.match(/rename = "([^"]+)"/)?.[1] ?? m[1])
    attrs = ''
  }
  return out
}
const NEED = {
  subagents: requiredFields('subagents.rs', 'SubagentsReq'),
  tasks: requiredFields('tasks.rs', 'TasksReq'),
  query: requiredFields('switch.rs', 'SwitchQueryReq'),
  run: requiredFields('switch.rs', 'SwitchRunReq'),
}

const PID = 'p_0123456789abcdef0123'
const QUERY_REPLY = { ok: true, canSwitch: true, idle: true, model: 'opus', pid: 220, sessionId: 'sid-1' }
// 假後台：少一個必填欄位就照 Tauri 的樣子拒收
const command = (kind, sent, reply) => async req => {
  sent.push([kind, req])
  const missing = NEED[kind].find(k => req?.[k] === undefined)
  if (missing) throw new Error(`invalid args \`req\` for command: missing field \`${missing}\``)
  return reply
}
const api = sent => ({
  authStatus: async () => ({ signed_in: true }),
  launchers: async () => ({ machines: [] }),
  partnerConsoleQuery: async () => ({}),
  subagentsQuery: command('subagents', sent, { count: 1, items: [{ id: 'a1', description: '查資料', kind: 'Explore' }] }),
  tasksQuery: command('tasks', sent, { items: [{ id: 't1', description: '跑測試', kind: 'bash' }] }),
  modelSwitchQuery: command('query', sent, QUERY_REPLY),
  modelSwitchRun: command('run', sent, { ok: true }),
})
const friend = (o = {}) => ({ id: `M1/${PID}`, node: 'M1', agent: '小牧', nick: '小牧', partnerId: PID, engine: 'claude', status: 'online', psm: '背景工作 1 件', ...o })
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const bar = async (f, a) => { const m = mountComponent(ActionBar, { friend: f, selfNode: 'M1', skin: 'line', api: a, callable: true }); await settle(m); return m }
const click = async (m, el) => { await m.trigger(el, 'click'); await settle(m) }
const sentOf = (sent, kind) => sent.filter(([k]) => k === kind).map(([, req]) => req)

test('後台四個請求結構要的欄位（讀 Rust 原始碼；改了這裡就要跟著改畫面）', () => {
  assert.deepEqual(NEED, { subagents: ['partner_id'], tasks: ['partner_id'], query: ['partner_id'], run: ['partner_id', 'pid', 'sessionId', 'model'] })
})

test('功能列：子代理與工作項目的查詢帶夥伴代號，清單出得來', async () => {
  const sent = []
  const m = await bar(friend(), api(sent))
  try {
    await click(m, m.find('[data-slot="subs"]'))
    assert.match(m.find('.ab-subs').textContent, /查資料/)
    await click(m, m.find('[data-slot="tasks"]'))
    assert.match(m.find('.ab-tasks').textContent, /跑測試/)
    assert.deepEqual(sentOf(sent, 'subagents').at(-1), { partner_id: PID })
    assert.deepEqual(sentOf(sent, 'tasks').at(-1), { partner_id: PID })
  } finally { m.unmount() }
})

test('功能列：切換模型查得到、確認後執行，兩次都帶同一位的夥伴代號', async () => {
  const sent = []
  const m = await bar(friend(), api(sent))
  try {
    await click(m, m.find('[data-slot="model"]'))
    await click(m, m.findByText('Sonnet'))
    await click(m, m.findByText('關掉並切換', 'button', m.document.body))   // 確認框掛在元件容器外
    assert.deepEqual(sentOf(sent, 'query'), [{ partner_id: PID }])
    assert.deepEqual(sentOf(sent, 'run'), [{ partner_id: PID, pid: 220, sessionId: 'sid-1', model: 'sonnet' }])
  } finally { m.unmount() }
})

test('#1763 功能列的切換模型框：切換中的句子跟清單頁那一框同一句', async () => {
  let release
  const m = await bar(friend(), { ...api([]), modelSwitchRun: () => new Promise(done => { release = done }) })
  try {
    await click(m, m.find('[data-slot="model"]'))
    await click(m, m.findByText('Sonnet'))
    await click(m, m.findByText('關掉並切換', 'button', m.document.body))
    assert.ok(m.document.body.textContent.includes(MODEL_SWITCHING_TEXT), '切換中顯示共用的那一句')
  } finally {
    release?.({ ok: true })
    await settle(m)
    m.unmount()
  }
})

test('#4126 功能列：有外掛的夥伴切換中，進度那一句不說會關窗', async () => {
  let release
  const sent = []
  const a = { ...api(sent), modelSwitchQuery: command('query', sent, { ...QUERY_REPLY, viaPlugin: true }), modelSwitchRun: () => new Promise(done => { release = done }) }
  const m = await bar(friend(), a)
  try {
    await click(m, m.find('[data-slot="model"]'))
    await click(m, m.findByText('Sonnet'))
    await click(m, m.findAll('.dlg button', m.document.body).find(b => b.textContent.trim() === '切換'))
    const text = m.document.body.textContent
    assert.ok(text.includes(MODEL_SWITCHING_PLUGIN_TEXT), '切換中顯示不關窗的那一句')
    assert.ok(!text.includes(MODEL_SWITCHING_TEXT))
    assert.ok(!text.includes('舊視窗關掉'))
  } finally {
    release?.({ ok: true })
    await settle(m)
    m.unmount()
  }
})

test('名單沒帶夥伴代號的條目：四個指令都不送（不退回拿名字猜）', async () => {
  const sent = []
  const m = await bar(friend({ partnerId: undefined }), api(sent))
  try {
    await click(m, m.find('[data-slot="subs"]'))
    await click(m, m.find('[data-slot="tasks"]'))
    await click(m, m.find('[data-slot="model"]'))
    assert.deepEqual(sent, [])
  } finally { m.unmount() }
  const sw = createModelSwitcher({ transport: api(sent) })
  const r = await sw.run({ raw: QUERY_REPLY }, 'sonnet')
  assert.equal(r.ok, false)
  assert.deepEqual(sent, [])
})

test('名單右鍵的切換模型用同一個控制器，送出前先存查詢結果與目標型號（切換途中換對象也不串），run 傳存好的那一份', () => {
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /modelSwitcher\.query\(c\.partnerId\)/)
  assert.match(js, /const \{ friendId, name, st \} = modelDlg, targetId = modelDlg\.target\.id/)
  assert.match(js, /modelSwitcher\.run\(st, targetId\)/)
})
