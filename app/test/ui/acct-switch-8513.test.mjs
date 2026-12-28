import test from 'node:test'
import assert from 'node:assert/strict'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import fs from 'node:fs'
import { CURRENT_UNREADABLE, createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { rosterView } from '../../ui/lib/account/account-roster.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'

globalThis.Vue ??= Vue
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')

const OLD = 'old@x.test', NEW = 'new@x.test'
const tick = () => new Promise(r => setTimeout(r, 1))
const iso = () => new Date().toISOString()
const make = (api, over = {}) => createAccountsUi({ api, reactive: Vue.reactive, local: false, log: () => {}, sleep: async () => {}, ...over })

test('#8513 同一個帳號接連在兩台按「切換」：兩台都寫「切換中…」、都不能按', async () => {
  const sent = []
  const ui = make({
    remoteRequest: async node => { sent.push(node); return { id: `id-${sent.length}` } },
    remoteStatus: async ids => ({ switches: [{ id: ids[0], status: 'pending' }] }), remoteList: async () => null, roster: async () => null,
  }, { sleep: () => new Promise(() => {}) })
  const dev = (key, label, over = {}) => ({ key, label, self: false, hidden: false, removed: false, online: true, kind: '電腦',
    vendors: [{ key: 'claude', reported: true, switchable: true, switchHint: '', accounts: [{ email: OLD, current: true }, { email: NEW, current: false }] }], ...over })
  const devices = [dev('P', '這台', { self: true, vendors: [] }), dev('W1', '工作機'), dev('W2', '家用機')]
  const my = rosterView({ now: iso(), accounts: [{ vendor: 'claude', account: NEW, plan: 'max', windows: [], seen_at: iso(), seen_node: 'W1', nodes: ['W1', 'W2'].map(node => ({ node, current: false, reported_at: iso() })) }] })
  const page = async () => {
    const st = { devices, accounts: ui.state, myAccounts: my, relogin: { target: '', kind: 'remote', stage: 'idle' } }
    const html = await renderToString(Vue.createSSRApp({ render: () => Vue.h(SettingsPanel, { st, catKey: 'accounts', meAv: '' }) }))
    return html.split(/(?=<div class="asn-acct-devrow)/).slice(1).map(row => {
      const [tag, text] = row.match(/<button[^>]*dv-devbtn[^>]*>(.*?)<\/button>/s) ?? ['', '']
      return [row.match(/工作機|家用機|這台/)?.[0], text.replace(/<[^>]+>/g, '').trim(), /^<button[^>]*disabled/.test(tag)]
    })
  }
  const press = (node, label) => { void ui.switchRow({ vendor: 'claude', email: NEW, node, label, synced: () => false }); return tick() }
  assert.deepEqual(await page(), [['工作機', '切換', false], ['家用機', '切換', false]])
  await press('W1', '工作機')
  assert.deepEqual(await page(), [['工作機', '切換中…', true], ['家用機', '切換', false]])
  await press('W2', '家用機')
  assert.deepEqual(await page(), [['工作機', '切換中…', true], ['家用機', '切換中…', true]])
  assert.deepEqual(sent, ['W1', 'W2'])
})

test('#8513 打開帳號頁時那次讀取很慢：切換完它才回來，「使用中」不會跳回舊的帳號', async () => {
  let using = OLD
  const waits = []
  const gate = (value, slow) => (slow ? new Promise(r => waits.push(() => r(value))) : Promise.resolve(value))
  const first = { roster: true, list: true }
  const slowOnce = key => { const was = first[key]; first[key] = false; return was }
  const ui = make({
    roster: () => gate({ now: iso(), accounts: [OLD, NEW].map(account => ({ vendor: 'claude', account, plan: 'max', windows: [], seen_at: iso(), seen_node: 'W1', nodes: [{ node: 'W1', current: account === using, reported_at: iso() }] })) }, slowOnce('roster')),
    remoteList: () => gate({ accounts: [OLD, NEW].map(email => ({ vendor: 'claude', email, current: email === using })), asn_online: true, reported_at: iso() }, slowOnce('list')),
    remoteRequest: async () => { using = NEW; return { id: 'i' } }, remoteStatus: async () => ({ switches: [{ id: 'i', status: 'ok' }] }),
  })
  const inRoster = () => rosterView(ui.state.roster).vendors.find(v => v.key === 'claude').accounts.filter(a => a.current).map(a => a.account)
  const inReport = () => ui.state.reports.W1.accounts.filter(a => a.current).map(a => a.email)
  const opened = Promise.all([ui.refreshRoster(), ui.loadReports(['W1'])])
  await ui.switchRow({ vendor: 'claude', email: NEW, node: 'W1', label: '工作機', synced: () => true })
  assert.deepEqual([inRoster(), inReport()], [[NEW], [NEW]])
  assert.equal(waits.length, 2)
  for (const go of waits) go()
  assert.deepEqual((await opened)[0], true)
  assert.deepEqual([inRoster(), inReport()], [[NEW], [NEW]])
})

test('#8513 還在讀的那台不會因為定時補讀再多打一次', async () => {
  let calls = 0
  const waits = []
  const ui = make({ remoteList: () => { calls++; return new Promise(r => waits.push(() => r({ accounts: [], asn_online: true }))) } })
  const a = ui.loadReports(['W1'])
  await ui.loadReports(['W1'])
  assert.equal(calls, 1)
  waits[0](); await a
  const b = ui.loadReports(['W1'])
  assert.equal(calls, 2)
  waits[1](); await b
})

function incoming(boxes) {
  const timers = [], notes = [], calls = []
  const api = { remotePending: async () => boxes[0], remoteApply: async (...a) => { calls.push(a) }, remoteDecline: async (...a) => { calls.push(a) }, list: async () => [], current: async () => null, remoteReport: async () => {} }
  const ui = make(api, { local: true, rosterOn: false, nodeLabel: () => '手機', notify: (text, kind) => notes.push([kind, text]), setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length - 1 }, clearTimer: i => { timers[i].off = true } })
  return { ui, timers, notes, calls, boxes }
}
const ROW = { id: 'ID1', email: NEW, requested_by: 'P', needs_confirm: true, vendor: 'claude' }

test('#8513 別台要求切換的確認框到期：自己收掉並說已經過期，不會切', async () => {
  const r = incoming([{ ask: [ROW], ask_left_ms: 540_000, done: [] }])
  await r.ui.readIncoming()
  assert.equal(r.ui.state.incoming.length, 1)
  assert.deepEqual(r.timers.map(x => x.ms), [540_500], '到期時自己再看一次')
  r.boxes[0] = { ask: [], ask_left_ms: null, done: [] }
  r.timers[0].fn(); await tick()
  const text = t('accounts.incoming_expired', { from: '手機', email: NEW })
  assert.match(text, /手機.*過期.*沒有切換/)
  assert.deepEqual(r.ui.state.incoming, [])
  assert.deepEqual(r.notes, [['fail', text]])
  assert.deepEqual([r.ui.state.msg, r.ui.state.msgKind], [text, 'fail'])
  assert.equal(r.timers.length, 1)
  assert.deepEqual(r.calls, [])
})

test('#8513 還沒到期、或自己按過拒絕的，不會說過期；重讀只留一個計時', async () => {
  const r = incoming([{ ask: [ROW], ask_left_ms: 540_000, done: [] }])
  await r.ui.readIncoming()
  await r.ui.readIncoming()
  assert.equal(r.ui.state.incoming.length, 1)
  assert.deepEqual(r.timers.map(x => x.off === true), [true, false])
  await r.ui.decline('ID1')
  r.boxes[0] = { ask: [], ask_left_ms: null, done: [] }
  await r.ui.readIncoming()
  assert.deepEqual(r.notes, [])
  assert.equal(r.timers.at(-1).off, true)
})

test('讀不到目前登入的帳號：畫面跟電腦端是同一句', () => {
  const rust = fs.readFileSync(new URL('../../src-tauri/src/vendors/claude/claude_login.rs', import.meta.url), 'utf8')
  assert.ok(rust.includes(`const UNREADABLE_TEXT: &str = "${CURRENT_UNREADABLE}";`))
})
