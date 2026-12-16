import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { authEntryOf, localReloginRowOf } from '../../ui/lib/account/auth-entry.mjs'
import { ENTRY_TEXT } from '../../ui/lib/account/auth-words.mjs'
import { AsnAuthEntry } from '../../ui/parts/auth-entry.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { mountComponent } from '../helpers/render.mjs'

const NOW = Date.parse('2026-12-16T03:00:00Z')
const friends = [{ node: 'S', device: '本機', engine: 'claude', kind: 'pc' }]
const selfDev = (failed, more = []) => buildDeviceTree({
  friends, nodeOrder: ['S'], selfNode: 'S', now: NOW,
  self: { claude: [{ email: 'a@x.test', plan: 'claude_max', current: true, ...(failed ? { login_failed: true } : {}) }, ...more] },
}).find(d => d.key === 'S')
const account = d => d.vendors.find(v => v.key === 'claude').accounts[0]

test('#4578：本機 Claude 登入失效，授權分頁的帳號列有「重新授權」，走本機這條路', () => {
  const d = selfDev(true)
  assert.equal(d.self, true)
  assert.equal(account(d).loginFailed, true)
  const e = authEntryOf(d, { supported: false, account: account(d) })
  assert.deepEqual([e.show, e.enabled, e.route, e.label], [true, true, 'local', ENTRY_TEXT.rowButton])
})

test('#4578：本機沒失效、或不是帳號列時，授權分頁照舊不給鈕', () => {
  const ok = selfDev(false)
  assert.equal(authEntryOf(ok, { supported: true, account: account(ok) }).show, false)
  assert.equal(authEntryOf(selfDev(true), { supported: true }).show, false)
})

test('#4578：按下去只通知上層走本機重新登入，不走遠端授權', async () => {
  const d = selfDev(true)
  const calls = []
  const m = mountComponent(AsnAuthEntry, { kind: 'row', dev: d, account: account(d), api: { supported: () => false, authorize: p => calls.push(p) } })
  try {
    await m.trigger(m.find('button'), 'click')
    assert.deepEqual(m.emitted('authorize').map(a => [a[0].node, a[0].route]), [['S', 'local']])
    assert.deepEqual(calls, [])
  } finally { m.unmount() }
})

test('#4578：設定頁把本機這一條接到登入提醒用的那個重新登入流程，進度畫在帳號列下面', () => {
  const src = fs.readFileSync(new URL('../../ui/lib/settings/settings-panel.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  assert.match(src, /@authorize="askLocalRelogin"/)
  assert.match(src, /<asn-account-action v-if="reloginHere\(dev\.key\) && localReloginRowOf\(dev, account\)" v-bind="reloginAttrs\(dev\.label\)"/)
  assert.match(src, /const askLocalRelogin = p => \{ if \(p\.route === 'local'\) act\('relogin-ask', \{ node: p\.node, kind: 'local' \}\) \}/)
  assert.equal(src.split('v-bind="reloginAttrs(').length - 1, 2)
})

test('#4578：本機有好幾個帳號時，確認框與進度只掛在第一個登入失效的帳號列，正常的帳號列不掛', () => {
  const d = selfDev(true, [{ email: 'b@x.test', plan: 'claude_pro', current: false }, { email: 'c@x.test', plan: 'claude_pro', current: false, login_failed: true }])
  const rows = d.vendors.find(v => v.key === 'claude').accounts
  assert.deepEqual(rows.map(a => a.email), ['a@x.test', 'b@x.test', 'c@x.test'])
  assert.deepEqual(rows.map(a => localReloginRowOf(d, a)), [true, false, false])
  assert.deepEqual(rows.map(a => authEntryOf(d, { account: a }).show), [true, false, true])
})
