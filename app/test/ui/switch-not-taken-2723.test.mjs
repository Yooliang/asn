// 別台遲遲沒取走切換指令時，發起端要講最多還要等多久（asn#2723）。電腦（帳號卡設備列、對話框）與手機（設備列、整頁）同一份字。
// 後台回的狀態照真的形狀：{ switches: [{ id, status }] }，狀態是 pending（沒人取）→ taken（取走了）→ ok／failed。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { acctErrorText } from '../../ui/lib/account/acct-error.mjs'
import { runAcctSwitch } from '../../ui/lib/mobile/mobile-acct.mjs'
import { SWITCH_BUSY_TEXT, SWITCH_NOT_TAKEN_TEXT, createSwitchTracker, switchFailReason, switchResultOf, switchRowKey } from '../../ui/lib/account/switch-result.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const MAIL = 'z@example.test'
const KEY = switchRowKey('claude', MAIL, 'W')
const statuses = list => { const q = [...list]; return () => ({ switches: [{ id: 'S1', status: q.length > 1 ? q.shift() : q[0] }] }) }
const SLOW_THEN_TAKEN = [...Array(12).fill('pending'), 'taken', 'taken', 'ok']   // 每 3 秒查一次：第 10 次查到的時候剛好 30 秒
const NOTE = { phase: 'waiting', text: SWITCH_NOT_TAKEN_TEXT }

// 每次睡之前（＝下一次查狀態前）記下那一列下方寫了什麼
async function desktop(list) {
  const next = statuses(list), rows = [], msgs = []
  let ui
  const invoke = async cmd => (cmd === 'acct_remote_request' ? { id: 'S1' } : cmd === 'acct_remote_status' ? next() : cmd === 'acct_remote_list' ? { accounts: [], asn_online: true } : null)
  ui = createAccountsUi({ invoke, reactive: o => o, sleep: async () => { rows.push(switchResultOf(ui.state.rowSwitch, KEY)); msgs.push(ui.state.remote.msg) } })
  return { ui, rows, msgs }
}

test('電腦帳號卡設備列：30 秒還沒被取走，那一列下方寫最多等多久；那台取走了就收掉', async () => {
  const { ui, rows } = await desktop(SLOW_THEN_TAKEN)
  await ui.switchRow({ vendor: 'claude', email: MAIL, node: 'W', label: '工作機', synced: () => true })
  assert.deepEqual(rows.slice(0, 10), Array(10).fill(null), '30 秒內只有鈕上的「切換中…」')
  assert.deepEqual(rows.slice(10, 13), [NOTE, NOTE, NOTE])
  assert.deepEqual(rows.slice(13, 15), [null, null], '取走了就不再寫「還沒收到」')
  assert.equal(switchResultOf(ui.state.rowSwitch, KEY).phase, 'ok')
})

test('電腦切換對話框：同樣 30 秒後換成那一句', async () => {
  const { ui, msgs } = await desktop(SLOW_THEN_TAKEN)
  ui.state.remote.node = 'W'
  await ui.remoteSwitch(MAIL)
  assert.match(msgs[9], /等對方電腦取走指令/)
  assert.equal(msgs[10], SWITCH_NOT_TAKEN_TEXT)
  assert.match(msgs[13], /等使用者按確認/)
})

test('手機：設備列與整頁切換同一句', async () => {
  const next = statuses(SLOW_THEN_TAKEN), rows = [], views = [], state = {}
  const transport = { acctSwitch: async () => ({ id: 'S1' }), acctStatus: async () => next() }
  const tracker = createSwitchTracker({ state, sleep: async () => {}, setTimer: () => {} })
  await tracker.press({
    key: KEY, label: '工作機',
    run: async note => { const v = await runAcctSwitch(transport, 'W', MAIL, { sleep: async () => { rows.push(switchResultOf(state, KEY)) }, onUpdate: u => { views.push(u.text); note(u.note ?? '') } }); return { ok: v.phase === 'done' } },
  })
  assert.deepEqual(rows.slice(0, 10), Array(10).fill(null))
  assert.deepEqual(rows.slice(10, 13), [NOTE, NOTE, NOTE])
  assert.equal(rows[13], null)
  assert.ok(views.includes(SWITCH_NOT_TAKEN_TEXT), '整頁切換用的就是回報出來的 text')
  assert.ok(jsSource('ui/pages/m/m.js').includes("onUpdate: u => note(u.note ?? '', u.cancel ?? null)"), '手機設備列要把那一句交給 note')
})

test('很快就有結果的不寫那一句', async () => {
  const { ui, rows } = await desktop(['pending', 'taken', 'ok'])
  await ui.switchRow({ vendor: 'claude', email: MAIL, node: 'W', label: '工作機', synced: () => true })
  assert.deepEqual(rows, [null, null, null])
})

test('「還有一個切換在處理」講清楚多久作廢，手機與電腦同一句；兩句的時間等於後台的作廢期限', () => {
  const busy = 'acct_switch HTTP 409 busy'
  assert.equal(switchFailReason({ error: busy }), SWITCH_BUSY_TEXT)
  assert.equal(acctErrorText(new Error(busy)), SWITCH_BUSY_TEXT)
  const sql = fs.readFileSync(new URL('../../../supabase/migrations/20261021040000_asn_account_switch.sql', import.meta.url), 'utf8')
  const minutes = status => sql.match(new RegExp(`where status = '${status}' and \\w+ <= now\\(\\) - interval '(\\d+) minutes'`))?.[1]
  assert.ok(SWITCH_NOT_TAKEN_TEXT.includes(`${minutes('pending')} 分鐘`), '沒人取走的期限')
  assert.ok(SWITCH_BUSY_TEXT.includes(`${minutes('taken')} 分鐘`), '取走了沒回報的期限')
})
