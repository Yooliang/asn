import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { ActionBar, barSlots, managePanelItems, moreMenuItems, partnerMenuItems } from '../../ui/lib/chat/actionbar.mjs'
import { PartnerOpDialog } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { TAKEOVER_API, takeoverElsewhereText, TAKEOVER_NOTE, TAKEOVER_TEXT, TakeoverDialog, showTakeoverElsewhere } from '../../ui/lib/partner/takeover.mjs'
import { createTaskManager } from '../../ui/lib/tasks/task-manager.mjs'

const PID = 'p_0123456789abcdef0123'
const LOOK = { external: true, ok: true, reason: '', pid: 220, sessionId: 'sid-220' }
const LONG_WHY = '工作資料夾（/home/u/工作）不在這台電腦允許的清單內，原本的視窗沒有關閉。請到這台的 設定 → 安全性，在「可以開新夥伴的資料夾」加上它，再按一次接手'
const MANUAL = "cd '/home/u/工作' && claude --resume sid-220"
const friend = (o = {}) => ({ id: `M1/${PID}`, node: 'M1', agent: '小牧', nick: '小牧', partnerId: PID, engine: 'claude', status: 'online', ...o })
const ops = { machines: { M1: { node: 'M1', online: true, launcher: { profiles: [{ id: 'claude' }] } } }, loaded: true, signedIn: true }
const api = (sent, { look = LOOK, run = { ok: true } } = {}) => ({
  authStatus: async () => ({ signed_in: true }),
  launchers: async () => ({ machines: [] }),
  claudeTakeoverQuery: async req => { sent.push(['query', req]); return typeof look === 'function' ? look() : look },
  claudeTakeoverRun: async req => { sent.push(['run', req]); return typeof run === 'function' ? run() : run },
})
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const mount = async (C, props) => { const m = mountComponent(C, props); await settle(m); return m }
const click = async (m, el) => { await m.trigger(el, 'click'); await settle(m) }
const bar = (a, f = friend(), skin = 'aero') => mount(ActionBar, { friend: f, selfNode: 'M1', skin, api: a })
const dlgText = m => m.document.body.querySelector('.dlg')?.textContent ?? ''
const inDlg = (m, text) => m.findByText(text, 'button', m.document.body)
const runs = sent => sent.filter(([k]) => k === 'run').map(([, r]) => r)

test('#4974 第 2 格：別的終端開的改放「接手」；ASN 開的、手機照舊是「終端」', () => {
  const ctx = { selfNode: 'M1', api: true, ops }
  const win = extra => barSlots(friend(), { ...ctx, ...extra }).find(s => s.key === 'window')
  assert.deepEqual(win({ takeover: LOOK }), { key: 'window', label: '接手', ok: true, reason: '', takeover: true })
  assert.equal(win({ takeover: { external: true, ok: false, reason: LONG_WHY } }).reason, LONG_WHY, '原因要整句，不能截掉怎麼辦')
  for (const extra of [{}, { takeover: { external: false } }, { takeover: LOOK, term: true }, { takeover: LOOK, phone: true }]) assert.equal(win(extra).label, '終端')
})

test('#4974 「接手」整排只有一顆：更多放一項，管理與名單右鍵不放', () => {
  const slots = Object.fromEntries(barSlots(friend(), { selfNode: 'M1', api: true, ops, takeover: LOOK }).map(s => [s.key, s]))
  const count = items => items.filter(i => i.label === '接手').length
  assert.equal(count(moreMenuItems(friend(), { ops, selfNode: 'M1', slots })), 1)
  assert.equal(count(managePanelItems(friend(), ops, [])), 0)
  assert.equal(count(partnerMenuItems(friend(), ops)), 0)
})

test('#4974 功能列：按接手先確認，寫明會發生什麼；確認才送，帶查到的程序與對話', async () => {
  const sent = []
  let release
  const m = await bar(api(sent, { run: () => new Promise(done => { release = done }) }))
  try {
    await click(m, m.find('[data-slot="window"]'))
    for (const words of ['會關掉原本的 Claude 視窗', '接回同一段對話', '環境變數帶不過來', '背景指令會一起關掉']) assert.ok(dlgText(m).includes(words), words)
    assert.deepEqual(runs(sent), [], '確認前不送')
    await click(m, inDlg(m, '關掉並接手'))
    assert.ok(dlgText(m).includes(TAKEOVER_TEXT.busy))
    await click(m, m.document.body.querySelector('.dlg-x'))
    assert.ok(dlgText(m).includes(TAKEOVER_TEXT.busy), '進行中關不掉')
    assert.deepEqual(runs(sent), [{ partner_id: PID, pid: 220, sessionId: 'sid-220' }])
    release({ ok: true })
    await settle(m)
    assert.ok(dlgText(m).includes(TAKEOVER_TEXT.done('小牧')))
  } finally { m.unmount() }
})

test('#4974 功能列：擋下時按鈕反灰、整句原因在提示，按了不開框', async () => {
  const sent = []
  const m = await bar(api(sent, { look: { ...LOOK, ok: false, reason: LONG_WHY } }))
  try {
    const btn = m.find('[data-slot="window"]')
    assert.equal(btn.getAttribute('aria-disabled'), 'true')
    assert.equal(btn.getAttribute('title'), LONG_WHY)
    await click(m, btn)
    assert.equal(dlgText(m), '')
    assert.deepEqual(runs(sent), [])
  } finally { m.unmount() }
})

test('#4974 別台電腦、離線、群組：不查能不能接手', async () => {
  for (const f of [friend({ node: 'W' }), friend({ status: 'offline' }), friend({ engine: 'pi' })]) {
    const sent = []
    const m = await bar(api(sent), f)
    try { assert.deepEqual(sent, []) } finally { m.unmount() }
  }
})

test('#4974 接手框：關掉了但沒開起來，寫原因並給可複製的接回指令', async () => {
  const run = { ok: false, stage: 'launch', reason: '原本的 Claude 已經關掉了，但新的沒開起來（終端服務沒回應）', manual: MANUAL, closed: true }
  const m = await mount(TakeoverDialog, { api: api([], { run }), partnerId: PID, name: '小牧' })
  try {
    await click(m, inDlg(m, '關掉並接手'))
    assert.ok(dlgText(m).includes(run.reason))
    assert.equal(m.document.body.querySelector('.model-manual').value, MANUAL)
    assert.ok(inDlg(m, '複製指令'))
  } finally { m.unmount() }
})

test('#4974 接手框：查不到、本來就是 ASN 開的、送出丟例外，畫面都講話', async () => {
  for (const [a, want] of [
    [api([], { look: () => { throw new Error('boom 503') } }), TAKEOVER_TEXT.unknown],
    [api([], { look: { external: false } }), TAKEOVER_TEXT.notExternal],
  ]) {
    const m = await mount(TakeoverDialog, { api: a, partnerId: PID, name: '小牧' })
    try {
      assert.ok(dlgText(m).includes(want), want)
      assert.ok(inDlg(m, '再查一次'))
      assert.ok(!inDlg(m, '關掉並接手'))
    } finally { m.unmount() }
  }
  const m = await mount(TakeoverDialog, { api: api([], { run: () => { throw new Error('invalid args') } }), partnerId: PID, name: '小牧' })
  try {
    await click(m, inDlg(m, '關掉並接手'))
    assert.ok(dlgText(m).includes(TAKEOVER_TEXT.failed))
    assert.ok(!dlgText(m).includes('invalid args'))
  } finally { m.unmount() }
})

test('#4974 工作管理員：Claude 那一列的「納入管理」走接手，其他列照舊', async () => {
  const rows = [
    { kind: 'claude', name: '小牧', engine: 'claude', pid: 220, by_asn: false, partner_id: PID, status: 'idle', memory_bytes: 1, started_ms: 1, cwd: '', term_id: null, live: true },
    { kind: 'process', name: 'grok #3（前景）', engine: 'grok', pid: 3, by_asn: false, status: null, memory_bytes: 1, started_ms: 1, cwd: '', term_id: null, live: true },
  ]
  const a = { taskManagerList: async () => ({ rows, known: [] }) }
  const tm = createTaskManager({ api: a, getFriends: () => [], getSelfNode: () => 'M1', getOpsCtx: () => ops, setTimer: () => 1, clearTimer: () => {}, log: () => {} })
  tm.open()
  await new Promise(r => setTimeout(r, 0))
  const [claude, grok] = tm.view().rows
  assert.equal(tm.takeover(grok.key), false)
  assert.equal(tm.view().takeover, null)
  assert.equal(tm.takeover(claude.key), true)
  assert.deepEqual(tm.view().takeover, { partnerId: PID, name: '小牧' })
  tm.cancel()
  assert.equal(tm.view().takeover, null)
  const src = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  assert.match(src('pages/list/list.js'), /case 'tm-adopt': if \(!taskMgr\.takeover\(String\(value \?\? ''\)\)\) void adoptLoad\(\)/)
  assert.match(src('lib/settings/settings-panel.mjs'), /<takeover-dialog v-if="st\.taskMgr && st\.taskMgr\.takeover"/)
})

test('#4974 手機與別台：詳情裡「自己開的」Claude 放反灰的接手，寫請到那台電腦操作', async () => {
  const mine = { engine: 'claude', opened_by: 'user' }
  assert.equal(showTakeoverElsewhere(mine, friend(), ''), true)
  assert.equal(showTakeoverElsewhere(mine, friend(), 'M1'), false)
  assert.equal(showTakeoverElsewhere({ ...mine, opened_by: 'asn' }, friend(), ''), false)
  const a = { partnerOp: async () => ({ id: 'o1' }), partnerOps: async () => ({ ops: [{ id: 'o1', status: 'ok', result: { ...mine, pid: 220 } }] }) }
  const m = mountComponent(PartnerOpDialog, { friend: friend(), op: 'info', item: { key: 'info', ok: true }, api: a, selfNode: '' })
  try {
    await waitFor(() => m.document.body.textContent.includes(takeoverElsewhereText()), { timeout: 8000, what: '詳情列出接手' })
    const btn = inDlg(m, '接手')
    assert.ok(btn.disabled)
    assert.equal(m.document.getElementById(btn.getAttribute('aria-describedby')).textContent, takeoverElsewhereText())
    assertNoEl(m.document.body, '.model-manual', '這裡不能操作')
  } finally { m.unmount() }
})

test('#4974 「更多」裡的接手帶一行「移到 ASN 終端」，失敗框不把「視窗已經關掉」講兩次', () => {
  assert.equal(TAKEOVER_NOTE, '移到 ASN 終端')
  const chat = fs.readFileSync(new URL('../../ui/lib/chat/actionbar.mjs', import.meta.url), 'utf8')
  assert.match(chat, /key: 'takeover'[^\n]*note: TAKEOVER_NOTE/)
  assert.equal(chat.split('<small class="ab-idle" v-else-if="it.note">{{ it.note }}</small>').length - 1, 2)
  assert.ok(!TAKEOVER_TEXT.manual.includes('已經關掉'))
})

test('#4974 工作管理員的快照經事件送到設定視窗後仍查得到能不能接手', async () => {
  const rows = [{ kind: 'claude', name: '小牧', engine: 'claude', pid: 220, by_asn: false, partner_id: PID, status: 'idle', memory_bytes: 1, started_ms: 1, cwd: '', term_id: null, live: true }]
  const tm = createTaskManager({ api: { taskManagerList: async () => ({ rows, known: [] }) }, getFriends: () => [], getSelfNode: () => 'M1', getOpsCtx: () => ops, setTimer: () => 1, clearTimer: () => {}, log: () => {} })
  tm.open()
  await new Promise(r => setTimeout(r, 0))
  tm.takeover(tm.view().rows[0].key)
  tm.close()
  assert.ok(tm.view().takeover, '切到別頁時進行中的接手框不被卸掉')
  tm.open()
  assert.equal(tm.view().takeover, null, '重開工作管理員不再跳出舊的接手框')
  tm.takeover(tm.view().rows[0].key)
  const sent = JSON.parse(JSON.stringify(tm.view().takeover))
  const asked = []
  const desk = { claudeTakeoverQuery: async req => { asked.push(req.partner_id); return { external: true, ok: true, pid: 220, sessionId: 's' } } }
  const m = await mountComponent(TakeoverDialog, sent, { provide: [[TAKEOVER_API, desk]] })
  try {
    await waitFor(() => asked.length === 1)
    assert.deepEqual(asked, [PID])
  } finally { m.unmount() }
  const src = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  for (const page of ['pages/panel/panel.js', 'pages/list/list.js']) assert.match(src(page), /app\.provide\(TAKEOVER_API, /)
})
