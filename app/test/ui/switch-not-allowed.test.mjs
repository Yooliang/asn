// 那台沒打開「允許別台設備替你的電腦切換帳號」時，發起端要講的是怎麼打開，不是「使用者沒有同意」。
// 原因欄那一句從 Rust 原始碼讀（trust.rs 的 NOT_ALLOWED），畫面這邊的常數跟它對不上就紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createAccountsUi, remoteStatusText } from '../../ui/lib/account/claude-accounts.mjs'
import { runAcctSwitch } from '../../ui/lib/mobile/mobile-acct.mjs'
import { SWITCH_NOT_ALLOWED_DETAIL, SWITCH_NOT_ALLOWED_TEXT, switchFailReason } from '../../ui/lib/account/switch-result.mjs'

const trust = fs.readFileSync(new URL('../../src-tauri/src/accounts/acct_remote/trust.rs', import.meta.url), 'utf8')
const NOT_ALLOWED = /pub const NOT_ALLOWED: &str = "([^"]+)";/.exec(trust)?.[1]
const refused = { id: 'i1', status: 'denied', detail: NOT_ALLOWED }
const declined = { id: 'i1', status: 'denied', detail: '對方電腦上的使用者沒有同意' }
const noWait = async () => {}

test('畫面認的原因和電腦回的是同一句', () => {
  assert.equal(SWITCH_NOT_ALLOWED_DETAIL, NOT_ALLOWED)
})

test('沒打開設定的講怎麼打開；按了不同意的照舊', () => {
  assert.equal(remoteStatusText(refused), SWITCH_NOT_ALLOWED_TEXT)
  assert.equal(switchFailReason(refused), SWITCH_NOT_ALLOWED_TEXT)
  assert.equal(remoteStatusText(declined), '對方電腦上的使用者沒有同意。')
  assert.equal(switchFailReason(declined), '那台的使用者沒有同意。')
  assert.equal(switchFailReason({ status: 'denied' }), '那台的使用者沒有同意。')
})

test('手機的切換流程：畫面那句與失敗原因都是怎麼打開', async () => {
  const transport = { acctSwitch: async () => ({ id: 'i1' }), acctStatus: async () => ({ switches: [refused] }) }
  const v = await runAcctSwitch(transport, 'N', 'b@x.test', { sleep: noWait })
  assert.equal(v.text, SWITCH_NOT_ALLOWED_TEXT)
  assert.equal(switchFailReason(v.fail), SWITCH_NOT_ALLOWED_TEXT)
})

test('電腦的切換對話框：寫怎麼打開', async () => {
  const replies = {
    acct_remote_list: { accounts: [{ vendor: 'claude', email: 'b@x.test' }], asn_online: true },
    acct_remote_request: { id: 'i1' },
    acct_remote_status: { switches: [refused] },
  }
  const ui = createAccountsUi({ invoke: async cmd => replies[cmd] ?? null, reactive: x => x, sleep: noWait, log: () => {} })
  await ui.remoteSelect('N')
  await ui.remoteSwitch('b@x.test')
  assert.equal(ui.state.remote.msg, SWITCH_NOT_ALLOWED_TEXT)
})
