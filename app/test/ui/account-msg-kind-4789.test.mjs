import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { INCOMPLETE_REASON, createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { AsnDeviceDesk } from '../../ui/parts/device-desk.mjs'
import { mountComponent } from '../helpers/render.mjs'

const BASE = { claude_accounts_list: [], claude_account_current: null, codex_account_current: null, grok_accounts_list: [], acct_remote_report: {} }
const mk = handlers => {
  const all = { ...BASE, ...handlers }
  const invoke = async (cmd, args) => {
    const h = all[cmd]
    if (h instanceof Error) throw h
    return typeof h === 'function' ? h(args) : h
  }
  return createAccountsUi({ invoke, reactive: o => o, sleep: async () => {} })
}
const lineOf = ui => {
  const m = mountComponent(AsnDeviceDesk, { dev: { key: 'S', label: '本機', self: true }, accounts: { allowSwitch: true, msg: ui.state.msg, msgKind: ui.state.msgKind } })
  try {
    const p = [...m.container.querySelectorAll('.dv-safety p.asn-status')].find(e => e.textContent.trim() === ui.state.msg)
    return p ? [...p.classList].find(c => c.startsWith('k-')) : ''
  } finally { m.unmount() }
}

const OK = {
  加入: [{ claude_account_save: { email: 'a@x.test' } }, ui => ui.addCurrent()],
  切換: [{ claude_account_switch: a => ({ email: a.email }) }, ui => ui.switchTo('a@x.test')],
  刪除: [{ claude_account_delete: null }, async ui => { await ui.remove('a@x.test'); await ui.remove('a@x.test') }],
  還原: [{ claude_account_undo: '已還原到切換前的帳號。' }, ui => ui.undo('ID1')],
  Grok切換: [{ grok_account_switch: { notice: '已切換' } }, ui => ui.grokSwitch('g@x.test')],
}
const FAIL = {
  加入: [{ claude_account_save: new Error('壞了') }, ui => ui.addCurrent()],
  切換: [{ claude_account_switch: new Error('壞了') }, ui => ui.switchTo('a@x.test')],
  刪除: [{ claude_account_delete: new Error('壞了') }, async ui => { await ui.remove('a@x.test'); await ui.remove('a@x.test') }],
  還原: [{ claude_account_undo: new Error('壞了') }, ui => ui.undo('ID1')],
  Grok切換: [{ grok_account_switch: new Error('壞了') }, ui => ui.grokSwitch('g@x.test')],
  讀清單: [{ claude_accounts_list: new Error('壞了') }, ui => ui.addCurrent()],
}

for (const [name, [handlers, act]] of Object.entries(OK)) {
  test(`#4789 帳號${name}成功：本機設備詳情畫成成功行`, async () => {
    const ui = mk({ claude_account_save: { email: 'a@x.test' }, ...handlers })
    await act(ui)
    assert.ok(ui.state.msg)
    assert.equal(ui.state.msgKind, 'ok')
    assert.equal(lineOf(ui), 'k-ok')
  })
}
for (const [name, [handlers, act]] of Object.entries(FAIL)) {
  test(`#4789 帳號${name}失敗：本機設備詳情畫成失敗行`, async () => {
    const ui = mk({ claude_account_save: new Error('壞了'), ...handlers })
    await act(ui)
    assert.ok(ui.state.msg)
    assert.equal(ui.state.msgKind, 'fail')
    assert.equal(lineOf(ui), 'k-fail')
  })
}

test('#4789 登入不完整的帳號擋下是失敗；按第一次刪除會清掉字與種類', async () => {
  const ui = mk({ claude_accounts_list: [{ email: 'b@x.test', login_incomplete: true }] })
  await ui.refresh()
  await ui.switchTo('b@x.test')
  assert.deepEqual([ui.state.msg, ui.state.msgKind], [INCOMPLETE_REASON, 'fail'])
  await ui.remove('b@x.test')
  assert.deepEqual([ui.state.msg, ui.state.msgKind], ['', ''])
})

test('#4789 清單頁把訊息種類一起交給設定頁', () => {
  assert.ok(fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8').includes('msgKind: accounts.state.msgKind'))
})
