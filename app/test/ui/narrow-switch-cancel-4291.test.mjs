import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { makeAccountsApi, makeMobileAccountApi, PHONE_ACCOUNT_CMDS } from '../../ui/lib/core/tauri.mjs'
import { acctRowRun } from '../../ui/lib/mobile/mobile-acct.mjs'
import { SWITCH_CANCEL_TEXT, SWITCH_NOT_TAKEN_TEXT, switchResultOf, switchRowKey } from '../../ui/lib/account/switch-result.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const MAIL = 'z@example.test'
const KEY = switchRowKey('claude', MAIL, 'pc')

test('#4291 第 11 項：窄版帳號卡的切換等太久時有「取消切換」，按了送 android_acct_cancel、那一列寫已取消', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    if (cmd === 'android_acct_switch') return { id: 'S1' }
    if (cmd === 'android_acct_status') return { switches: [{ id: 'S1', status: 'pending' }] }
    return null
  }
  let ui = null
  let offered = null
  const sleep = async () => {
    const r = switchResultOf(ui.state.rowSwitch, KEY)
    if (!offered && r?.cancel) { offered = { ...r }; await r.cancel.run() }
  }
  ui = createAccountsUi({ invoke, api: makeAccountsApi(invoke, PHONE_ACCOUNT_CMDS), remoteRun: acctRowRun(makeMobileAccountApi(invoke)), reactive: o => o, sleep, local: false })
  const out = await ui.switchRow({ vendor: 'claude', email: MAIL, node: 'pc', label: '電腦', synced: () => false })
  assert.ok(offered, '切換中那一列要有取消鈕')
  assert.equal(offered.text, SWITCH_NOT_TAKEN_TEXT)
  assert.equal(offered.cancel.label, SWITCH_CANCEL_TEXT.button)
  assert.deepEqual(calls.filter(c => c[0] === 'android_acct_cancel'), [['android_acct_cancel', { id: 'S1' }]])
  assert.equal(out.phase, 'cancelled')
  assert.equal(out.text, SWITCH_CANCEL_TEXT.done)
})

test('#4291 第 11 項：清單頁在手機上把可取消的切換交給帳號卡，電腦照舊', () => {
  assert.ok(jsSource('ui/pages/list/use-devices-voice.mjs').includes('remoteRun: accountPhoneApi?.run ?? null,'))
})

test('#1917 手機切別台的 Grok 帳號：送出去的是 grok，不會被當成 Claude', async () => {
  const sent = []
  const invoke = async (cmd, args) => {
    if (cmd === 'android_acct_switch') { sent.push(args); return { id: 'S1' } }
    return cmd === 'android_acct_status' ? { switches: [{ id: 'S1', status: 'ok' }] } : null
  }
  const ui = createAccountsUi({ invoke, api: makeAccountsApi(invoke, PHONE_ACCOUNT_CMDS), remoteRun: acctRowRun(makeMobileAccountApi(invoke)), reactive: o => o, sleep: async () => {}, local: false })
  const out = await ui.switchRow({ vendor: 'grok', email: MAIL, node: 'pc', label: '電腦', synced: () => true })
  assert.equal(out.phase, 'ok')
  const [{ clientId, ...asked }] = sent
  assert.match(clientId, /^[0-9a-f-]{36}$/)
  assert.deepEqual([sent.length, asked], [1, { node: 'pc', email: MAIL, vendor: 'grok' }])
})
