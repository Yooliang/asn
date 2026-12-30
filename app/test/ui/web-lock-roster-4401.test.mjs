import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'

globalThis.crypto ??= webcrypto
globalThis.__TAURI__ = { core: { invoke: async () => null } }
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
const { WEB_LOCK_TEXT } = await import('../../ui/lib/settings/web-lock.mjs')
const { ROSTER_TEXT } = await import('../../ui/lib/account/account-roster.mjs')
const DOC = { globals: { Document: class FakeDocument {} } }
const ST = { status: 'online', myAccounts: null }

const mkAccounts = opts => {
  const calls = []
  const invoke = async cmd => { calls.push(cmd); return cmd === 'acct_roster' ? { accounts: [] } : null }
  return { calls, ui: createAccountsUi({ invoke, reactive: o => o, sleep: async () => {}, ...opts }) }
}

test('#4401 帳號頁讀不到清單：網頁寫「請在手機或電腦看」，電腦與手機仍寫「請稍後再開一次」', async () => {
  const web = mountComponent(SettingsPanel, { st: ST, catKey: 'accounts', caps: capsWeb, webLock: true }, DOC)
  try {
    await waitFor(() => web.container.textContent.includes(WEB_LOCK_TEXT.accounts), { what: '網頁的白話說明' })
    assert.ok(!web.container.textContent.includes(ROSTER_TEXT.noList))
  } finally { web.unmount() }
  for (const caps of [capsDesktop, capsAndroid]) {
    const m = mountComponent(SettingsPanel, { st: ST, catKey: 'accounts', caps }, DOC)
    try {
      await waitFor(() => m.container.textContent.includes(ROSTER_TEXT.noList), { what: '照舊的說明' })
      assert.ok(!m.container.textContent.includes(WEB_LOCK_TEXT.accounts))
    } finally { m.unmount() }
  }
})

test('#4401 帳號清單讀取：網頁（rosterOn 關）不去讀；預設與電腦、手機照舊讀', async () => {
  const off = mkAccounts({ rosterOn: false })
  await off.ui.refreshRoster()
  assert.deepEqual(off.calls, [])
  const on = mkAccounts({})
  await on.ui.refreshRoster()
  assert.ok(on.calls.length > 0)
})

test('#4401 兩個新能力：電腦與手機有、網頁沒有', () => {
  for (const k of ['knownPeers', 'accountRoster']) assert.deepEqual([capsDesktop[k], capsAndroid[k], capsWeb[k]], [true, true, false], k)
})

test('#4401 接線：認得的電腦清單看 knownPeers、帳號清單看 accountRoster', () => {
  assert.match(jsSource('ui/pages/list/launch-state.mjs'), /export async function refreshKnown\(\) \{\n  if \(!caps\.knownPeers\) return\n/)
  assert.match(jsSource('ui/pages/list/use-devices-voice.mjs'), /local: caps\.hostAgents,\n\s+rosterOn: caps\.accountRoster,/)
  assert.match(jsSource('ui/lib/settings/settings-panel.mjs'), /caps\.accountRoster \? ROSTER_TEXT\.noList : WEB_LOCK_TEXT\.accounts/)
})

test('#4401 帳號頁清單／額度牆切換：網頁不出現，電腦與手機照舊', async () => {
  const web = mountComponent(SettingsPanel, { st: ST, catKey: 'accounts', title: '帳號', caps: capsWeb, webLock: true }, DOC)
  try {
    await waitFor(() => web.container.textContent.includes(WEB_LOCK_TEXT.accounts), { what: '網頁的白話說明' })
    assertNoEl(web, '.asn-acct-viewtoggle', '網頁不該有清單／額度牆切換')
  } finally { web.unmount() }
  for (const caps of [capsDesktop, capsAndroid]) {
    const m = mountComponent(SettingsPanel, { st: ST, catKey: 'accounts', title: '帳號', caps }, DOC)
    try {
      await waitFor(() => m.find('.asn-acct-viewtoggle'), { what: '清單／額度牆切換' })
    } finally { m.unmount() }
  }
  assert.match(jsSource('ui/pages/list/list.html'), /<asn-account-view-toggle v-if="caps\.accountRoster !== false && narrowSet\.acctTab === 'accounts'"/)
})
