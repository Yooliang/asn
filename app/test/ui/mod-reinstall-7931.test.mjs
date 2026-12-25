import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { modAction, modStatusLine } from '../../ui/lib/settings/mod-line.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'

globalThis.__TAURI__ = { core: { invoke: async cmd => (cmd === 'auth_status' ? { signed_in: true, email: 'a@example.com' } : null) } }
const { SettingsPanel, SETTING_OPS } = await import('../../ui/lib/settings/settings-panel.mjs')
const BRIDGE = { compactHandoff: true, compactN: 4, compactQuotaPct: 98, busy: false, error: '' }
const stOf = (mod, modFresh = false) => ({ devices: [], myAccounts: null, bridge: BRIDGE, accounts: { list: [], current: null, busy: false, msg: '', mod, modFresh }, closeTo: 'tray', trayOk: true, autostart: { supported: false }, guard: null, launch: { tools: [], checking: false, maxPerHour: 6, cwdList: [], cwdSuggest: [] } })
const reactive = o => o
const ui = answers => {
  const calls = []
  const invoke = async (cmd, args) => { calls.push([cmd, args]); const a = answers[cmd]; return typeof a === 'function' ? a() : a }
  return { calls, acc: createAccountsUi({ invoke, reactive, sleep: async () => {} }) }
}

test('只有被移除、沒裝成功、沒更新成功時才有按鈕', () => {
  assert.equal(modAction({ state: 'removed' }), '裝回來')
  assert.equal(modAction({ state: 'failed' }), '再試一次')
  assert.equal(modAction({ state: 'update_failed' }), '再試一次')
  for (const state of ['installed', 'checking', 'installing', 'no_claude', 'weird']) assert.equal(modAction({ state }), '', state)
  assert.equal(modAction(null), '')
})

test('按「裝回來」：先寫正在安裝，裝好說開著的夥伴要重開；離開再打開就不再重複說', async () => {
  let done
  const { acc, calls } = ui({ claude_mod_report: { state: 'removed' }, claude_mod_check: () => new Promise(r => { done = r }) })
  await acc.refreshMod()
  const line = () => modStatusLine(acc.state.mod, acc.state.modFresh)
  assert.match(line(), /外掛已被移除/)
  const going = acc.installMod()
  assert.equal(line(), '正在安裝…')
  void acc.installMod()
  await acc.refreshMod()
  assert.equal(line(), '正在安裝…', '裝到一半打開設定頁，不會變回已移除')
  assert.deepEqual(calls.filter(c => c[0] === 'claude_mod_check'), [['claude_mod_check', { again: true }]], '連按只裝一次')
  done({ state: 'installed', version: '1.2.3' })
  await going
  assert.equal(line(), '已安裝 v1.2.3，ASN 更新時會一起更新。開著的夥伴要重開視窗才會接上')
  await acc.refreshMod()
  assert.match(line(), /外掛已被移除/, '再打開設定頁，照電腦端當下的答案')
})

test('沒裝成功照實說，按鈕留著可以再按', async () => {
  const bad = ui({ claude_mod_check: { state: 'failed', reason: 'x' } }).acc
  await bad.installMod()
  assert.equal(modStatusLine(bad.state.mod, bad.state.modFresh), '安裝沒有成功，重新開啟 ASN 會再試一次')
  assert.equal(modAction(bad.state.mod), '再試一次')
  const broken = ui({ claude_mod_check: () => { throw new Error('x') } }).acc
  await broken.installMod()
  assert.equal(broken.state.mod.state, 'failed')
  assert.equal(broken.state.modFresh, false)
})

test('設定頁：被移除時那一行旁邊有「裝回來」，按了送出去；裝著的時候沒有按鈕', async () => {
  const section = m => m.find('[aria-label="Claude 外掛"]')
  const gone = mountComponent(SettingsPanel, { catKey: 'advanced:claude', st: stOf({ state: 'removed' }), meAv: '' })
  try {
    await gone.nextTick()
    assert.match(section(gone).querySelector('[role="status"]').textContent, /外掛已被移除/)
    const btn = section(gone).querySelector('button')
    assert.equal(btn.textContent.trim(), '裝回來')
    await gone.trigger(btn, 'click')
    assert.deepEqual(gone.emitted('act').map(a => a[0]), ['mod-install'])
  } finally { gone.unmount() }
  const here = mountComponent(SettingsPanel, { catKey: 'advanced:claude', st: stOf({ state: 'installed', version: '1.2.3' }, true), meAv: '' })
  try {
    await here.nextTick()
    assert.match(section(here).textContent, /已安裝 v1\.2\.3.*要重開視窗才會接上/)
    assert.equal(section(here).querySelectorAll('button').length, 0)
  } finally { here.unmount() }
})

test('名單頁接線：按鈕真的去裝，打開 Claude 那一頁就再看一次外掛還在不在', () => {
  const list = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  assert.ok(SETTING_OPS.includes('mod-install'))
  assert.match(list, /case 'mod-install': await accounts\.installMod\(\); break/)
  assert.match(list, /advancedVendorOf\(k\) === 'claude'\) void accounts\.refreshMod\(\)/)
  assert.match(list, /modFresh: accounts\.state\.modFresh/)
})
