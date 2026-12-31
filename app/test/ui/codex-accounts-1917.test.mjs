import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { codexLine, createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { accountDeviceRows } from '../../ui/lib/account/account-roster.mjs'
import { PHONE_ACCOUNT_CMDS, makeAccountsApi, makeMobileAccountApi } from '../../ui/lib/core/tauri.mjs'
import { acctRowRun } from '../../ui/lib/mobile/mobile-acct.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { rowSwitchOf, switchNotice, switchVendorOf, switchableVendors } from '../../ui/lib/account/switch-vendors.mjs'

const NOW = Date.parse('2026-12-27T07:00:00Z')
const SAVED = [{ email: 'a@x.test', plan: 'plus', current: true }, { email: 'b@x.test', plan: 'pro', current: false }]
const on = async work => {
  globalThis.__smokeCodexManage = true
  try { return await work() } finally { delete globalThis.__smokeCodexManage }
}

function screen() {
  const calls = []
  const answers = { claude_accounts_list: [], claude_account_current: null, grok_accounts_list: [], codex_account_current: { email: 'a@x.test', plan: 'plus', mode: 'chatgpt' }, codex_accounts_list: SAVED, codex_account_switch: { email: 'b@x.test', notice: '切換好了。開著的 Codex 視窗還是舊帳號，要關掉重開才會換' }, acct_remote_report: {}, acct_remote_request: { id: 'i1' }, acct_remote_status: { switches: [{ id: 'i1', status: 'ok' }] } }
  const invoke = async (cmd, args) => { calls.push([cmd, args]); return answers[cmd] }
  const ui = createAccountsUi({ invoke, reactive: o => o, sleep: async () => {}, now: () => NOW, log: () => {} })
  return { ui, calls }
}

const tree = ({ saved, ...self }, reports = {}) => buildDeviceTree({ codexSaved: saved, friends: [{ name: '小寇', node: 'W', engine: 'codex', status: 'idle' }], nodeNames: { H: '桌機', W: '工作機' }, selfNode: 'H', asn: { H: ['H-ASN'], W: ['W-ASN'] }, launchers: {}, reports, roster: null, now: NOW, self: { claude: [], grok: [], codex: self } })
const mine = { loggedIn: true, text: codexLine({ email: 'a@x.test', plan: 'plus', mode: 'chatgpt' }), saved: SAVED }
const remote = { W: { asnOnline: true, reportedAt: new Date(NOW).toISOString(), accounts: SAVED.map(a => ({ vendor: 'codex', ...a })) } }
const rowOf = (devices, node) => accountDeviceRows(devices, 'codex', 'b@x.test', [], { now: NOW }).find(r => r.node === node)

test('#1917 Codex 帳號：入口沒開就不查、不給切換，畫面跟以前一樣', async () => {
  const { ui, calls } = screen()
  await ui.refresh()
  assert.deepEqual(ui.state.codexSaved, [])
  assert.ok(!calls.some(([c]) => c === 'codex_accounts_list'))
  assert.deepEqual(switchableVendors(), ['claude', 'grok'])
  assert.equal(rowOf(tree(mine), 'H').state, 'blocked')
})

test('#1917 Codex 帳號：這台存著兩個就能切，切完重讀清單，訊息講要重開視窗', () => on(async () => {
  const { ui, calls } = screen()
  await ui.refresh()
  assert.deepEqual(ui.state.codexSaved, SAVED)
  assert.equal(rowOf(tree({ ...mine, saved: ui.state.codexSaved }), 'H').state, 'switch')
  assert.deepEqual(accountDeviceRows(tree(mine), 'codex', 'a@x.test', [], { now: NOW }).map(r => r.state), ['current'])
  await ui.codexSwitch('b@x.test')
  assert.deepEqual(calls.find(([c]) => c === 'codex_account_switch')[1], { email: 'b@x.test' })
  assert.match(ui.state.msg, /關掉重開/)
  assert.equal(calls.filter(([c]) => c === 'codex_accounts_list').length, 2)
}))

test('#1917 Codex 帳號：別台回報兩個以上才給切，送出去帶的是 codex', () => on(async () => {
  assert.equal(rowOf(tree(mine, remote), 'W').state, 'switch')
  const { ui, calls } = screen()
  await ui.remoteSelect('W', 'codex')
  await ui.remoteSwitch('b@x.test')
  const { clientId, ...asked } = calls.find(([c]) => c === 'acct_remote_request')[1]
  assert.match(clientId, /^[0-9a-f-]{36}$/)
  assert.deepEqual(asked, { node: 'W', email: 'b@x.test', vendor: 'codex' })
}))

test('#1917 手機切別台的 Codex 帳號：入口開了才列得出來，送出去的是 codex', () => on(async () => {
  assert.deepEqual(switchableVendors(), ['claude', 'codex', 'grok'])
  const sent = []
  const invoke = async (cmd, args) => {
    if (cmd === 'android_acct_switch') { sent.push(args); return { id: 'S1' } }
    return cmd === 'android_acct_status' ? { switches: [{ id: 'S1', status: 'ok' }] } : null
  }
  const ui = createAccountsUi({ invoke, api: makeAccountsApi(invoke, PHONE_ACCOUNT_CMDS), remoteRun: acctRowRun(makeMobileAccountApi(invoke)), switchVendors: switchableVendors(), reactive: o => o, sleep: async () => {}, local: false })
  assert.equal((await ui.switchRow({ vendor: 'codex', email: 'b@x.test', node: 'W', label: '工作機', synced: () => true })).phase, 'ok')
  const [{ clientId, ...asked }] = sent
  assert.match(clientId, /^[0-9a-f-]{36}$/)
  assert.deepEqual([sent.length, asked], [1, { node: 'W', email: 'b@x.test', vendor: 'codex' }])
}))

test('#1917 切完的說明：Claude 不用重開，Codex、Grok 要重開；不認得的廠牌當 Claude', () => {
  assert.match(switchNotice('claude'), /不用重開/)
  for (const [v, name] of [['codex', 'Codex'], ['grok', 'Grok']]) assert.match(switchNotice(v), new RegExp(`${name} 視窗要關掉重開`))
  assert.equal(switchVendorOf('toString'), 'claude')
})

test('#1917 這台正在用的 Codex 帳號只列一次，不會又列成可切換；用 API 金鑰登入時存著的都照列', () => on(() => {
  const codexOf = self => tree(self).find(d => d.key === 'H').vendors.find(v => v.key === 'codex').accounts
  assert.deepEqual(codexOf(mine).map(a => [a.email, a.current]), [['a@x.test', true], ['b@x.test', false]])
  const keyed = { loggedIn: true, text: codexLine({ mode: 'api_key' }), saved: SAVED.map(a => ({ ...a, current: false })) }
  assert.deepEqual(codexOf(keyed).map(a => a.current), [true, false, false])
}))

test('#1917 帳號卡的設備列按切換 Codex，切的是 Codex，不是 Claude；不能切的廠牌什麼都不送', t => on(async () => {
  const pressed = vendor => rowSwitchOf({ vendor, email: 'b@x.test', node: 'H', label: '桌機', self: true })
  for (const vendor of ['claude', 'codex', 'grok']) assert.equal(pressed(vendor).vendor, vendor)
  t.mock.method(console, 'error', () => {})
  assert.equal(pressed('gemini'), null)
  assert.equal(pressed(undefined), null)
  const list = readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  assert.match(readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8'), /buildDeviceTree\(\{[^}]*codexSaved: accounts\.state\.codexSaved,/)
  const handler = list.split('const switchAccountRow = ')[1].split('const deviceAcctTitleText')[0]
  assert.match(handler, /rowSwitchOf\(v/)
  assert.match(handler, /accounts\.switchRow\(\{ \.\.\.row,/)
  assert.doesNotMatch(handler, /'claude'|'grok'/)
}))
