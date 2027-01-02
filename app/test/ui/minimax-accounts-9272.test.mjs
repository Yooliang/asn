import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { accountDeviceRows } from '../../ui/lib/account/account-roster.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { rowSwitchOf, switchNotice, switchableVendors } from '../../ui/lib/account/switch-vendors.mjs'
import { acctSwitchBody } from '../../ui/lib/web/web-remote-ops.mjs'
import { minimaxView } from '../../ui/lib/account/minimax-accounts.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'
import { mountComponent } from '../helpers/render.mjs'

const NOW = Date.parse('2027-01-02T07:00:00Z')
const SAVED = [{ email: 'a@x.test', current: true }, { email: 'b@x.test', current: false }]
const on = async work => {
  globalThis.__smokeMinimaxAccounts = true
  try { return await work() } finally { delete globalThis.__smokeMinimaxAccounts }
}

function screen(more = {}) {
  const calls = []
  const answers = { claude_accounts_list: [], grok_accounts_list: [], minimax_accounts_list: { on: true, needs_email: false, saved: SAVED }, ...more }
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    const a = answers[cmd]
    return typeof a === 'function' ? a(args) : a
  }
  return { ui: createAccountsUi({ invoke, reactive: o => o, sleep: async () => {}, now: () => NOW, log: () => {}, transport: { accountSwitch: async (vendor, email) => { calls.push(['切換', vendor, email]) } } }), calls, answers }
}

const tree = (minimaxSaved, reports = {}) => buildDeviceTree({ minimaxSaved, friends: [{ name: '小寇', node: 'W', engine: 'minimax', status: 'idle' }], nodeNames: { H: '桌機', W: '工作機' }, selfNode: 'H', asn: { H: ['H-ASN'], W: ['W-ASN'] }, launchers: {}, reports, roster: null, now: NOW, self: { claude: [], grok: [], codex: null } })
const rowOf = (devices, node) => accountDeviceRows(devices, 'minimax', 'b@x.test', [], { now: NOW }).find(r => r.node === node)

test('#9272 MiniMax 帳號：入口沒開就不查、不給切換', async () => {
  const { ui, calls } = screen()
  await ui.refresh()
  assert.deepEqual(ui.state.minimax.saved, [])
  assert.ok(!calls.some(([c]) => c === 'minimax_accounts_list'))
  assert.deepEqual(switchableVendors(), ['claude', 'grok'])
})

test('#9272 MiniMax 帳號：這台存著兩個就能切，切的是 MiniMax；別台回報兩個以上也能切', () => on(async () => {
  const { ui, calls } = screen()
  await ui.refresh()
  assert.deepEqual(ui.state.minimax.saved, SAVED)
  assert.equal(rowOf(tree(ui.state.minimax.saved), 'H').state, 'switch')
  const pressed = rowSwitchOf({ vendor: 'minimax', email: 'b@x.test', node: 'H', label: '桌機' })
  await ui.switchRow({ ...pressed, self: true, synced: () => true })
  assert.deepEqual(calls.filter(([c]) => c === '切換'), [['切換', 'minimax', 'b@x.test']])
  const reports = { W: { asnOnline: true, reportedAt: new Date(NOW).toISOString(), accounts: SAVED.map(a => ({ vendor: 'minimax', plan: '', ...a })) } }
  assert.equal(rowOf(tree([], reports), 'W').state, 'switch')
  assert.match(switchNotice('minimax'), /MiniMax 視窗要關掉重開/)
  assert.deepEqual(acctSwitchBody({ node: 'W', email: 'b@x.test', vendor: 'minimax' }), { node: 'W', vendor: 'minimax', email: 'b@x.test' })
}))

test('#9272 MiniMax 帳號：沒填過 email 的登入，填了就記住並重讀；填不成講原因，重新整理後那句話收掉', () => on(async () => {
  const { ui, calls, answers } = screen({ minimax_accounts_list: { on: true, needs_email: true, saved: [] }, minimax_account_name: ({ email }) => { answers.minimax_accounts_list = { on: true, needs_email: false, saved: [SAVED[0]] }; return email.toLowerCase() } })
  await ui.refresh()
  assert.equal(ui.state.minimax.needsEmail, true)
  await ui.minimaxName('A@x.test')
  assert.deepEqual(calls.find(([c]) => c === 'minimax_account_name')[1], { email: 'A@x.test' })
  assert.deepEqual([ui.state.minimax.needsEmail, ui.state.minimax.saved.length, ui.state.minimax.failed], [false, 1, false])
  assert.match(ui.state.minimax.msg, /a@x\.test/)
  answers.minimax_account_name = () => { throw '這個 email 已經記了另一個 MiniMax 登入，請換一個' }
  await ui.minimaxName('a@x.test')
  assert.deepEqual([ui.state.minimax.failed, ui.state.minimax.msg], [true, '這個 email 已經記了另一個 MiniMax 登入，請換一個'])
  await ui.refresh()
  assert.equal(ui.state.minimax.msg, '')
}))

const words = m => m.container.textContent
const card = async (raw, look, more = {}) => {
  let st
  const m = mountComponent(SettingsPanel, Vue => ({ st: st = Vue.reactive({ devices: [], launch: { tools: [] }, accounts: { list: [], busy: false, remote: { devices: [], list: [] }, minimax: { ...minimaxView(raw), ...more } } }), meAv: '', catKey: 'advanced:minimax' }))
  try { await m.nextTick(); await look(m, st.accounts.minimax) } finally { m.unmount() }
}

test('#9272 進階設定的 MiniMax 頁：沒填過才有 email 欄，按「記住」送出去；填過寫幾個帳號；沒登入講原因；沒開放就不畫', async () => {
  await card({ on: true, needs_email: true, saved: [] }, async (m, st) => {
    const input = m.find('form.dv-mm input')
    assert.deepEqual([input.type, input.getAttribute('aria-label')], ['email', t('minimax_account.email')])
    await m.trigger(input, 'input', { value: 'a@x.test' })
    await m.trigger(m.find('form.dv-mm'), 'submit')
    assert.deepEqual(m.emitted('act').at(-1), ['minimax-name', 'a@x.test'])
    Object.assign(st, minimaxView({ on: true, needs_email: false, saved: SAVED }), { msg: t('minimax_account.kept', { email: 'a@x.test' }) })
    await m.nextTick()
    assert.ok(!m.find('form.dv-mm'))
    assert.ok(words(m).includes(t('minimax_account.count', { count: 2 })))
    assert.ok(m.find('.asn-status.k-ok').textContent.includes('a@x.test'))
  })
  await card({ on: true, needs_email: false, saved: [] }, m => assert.ok(words(m).includes(t('minimax_account.not_signed_in'))))
  await card({ on: true, needs_email: false, renewing: true, saved: SAVED.map(a => ({ ...a, current: false })) }, m => {
    assert.ok(words(m).includes(t('minimax_account.busy')))
    assert.ok(!words(m).includes(t('minimax_account.not_signed_in')), '正在更新登入不能說成沒登入')
  })
  await card({ on: false, needs_email: false, saved: [] }, m => assert.ok(!words(m).includes(t('minimax_account.not_signed_in'))))
})
