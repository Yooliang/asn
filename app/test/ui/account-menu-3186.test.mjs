import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { narrowPanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { acctPage } from '../../ui/lib/mobile/mobile-fourth.mjs'
import { accountMenuItems } from '../../ui/lib/account/quota-readers.mjs'
import { rosterView } from '../../ui/lib/account/account-roster.mjs'

const AT = '2026-12-01T00:00:00.000Z'
const state = () => ({
  devices: [withIdentity({ key: 'PC', label: 'PC', self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [{ key: 'claude', label: 'claude', accounts: [{ email: 'c@example.com', current: false }], switchable: true }] })],
  accounts: { allowSwitch: false, current: null, autoNote: '', msg: '', switchVendors: null },
  myAccounts: rosterView({ now: AT, accounts: [{ vendor: 'claude', account: 'c@example.com', plan: 'pro', windows: [], seen_at: AT, seen_node: 'PC', nodes: [{ node: 'PC', current: false, reported_at: AT }] }] }, { nodeLabel: () => 'PC', now: Date.parse(AT) }),
  quotaReaders: { extraDirs: [], status: {}, minimax: [], minimaxSupported: false, grokInstalled: false, agyInstalled: false, busy: false, msg: '' },
  notify: {}, nowPlaying: { on: false }, log: [], version: '1',
})

const menuCount = async props => {
  const m = mountComponent(SettingsPanel, { meAv: '', st: state(), ...props })
  try {
    for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
    assert.ok(m.container.textContent.includes('c@example.com'), '帳號卡有畫出來')
    return m.container.innerHTML.split('更多動作 c@example.com').length - 1
  } finally { m.unmount() }
}

test('#3186 帳號卡「…」選單三個項目只有這個選單能做：沒有第二個入口，所以電腦窄版不拿掉', async () => {
  const items = [...accountMenuItems(false), ...accountMenuItems(true)].map(i => i.key)
  assert.deepEqual([...new Set(items)].sort(), ['share', 'unshare'])
  const sources = []
  const walk = dir => { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = `${dir}/${f.name}`; if (f.isDirectory()) { if (f.name !== 'vendor') walk(p) } else if (/\.(mjs|js|html)$/.test(f.name)) sources.push([p, fs.readFileSync(p, 'utf8')]) } }
  walk(new URL('../../ui', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
  const callers = sources.filter(([, s]) => /act\('quota-(share|unshare)'/.test(s)).map(([p]) => p.split('/').pop())
  assert.deepEqual(callers, ['settings-panel.mjs'], '產生、重新產生、撤銷查詢代碼只從帳號卡的選單送出')
  assert.equal(await menuCount({ layout: 'stack', catKey: 'accounts' }), 1, '電腦的窄版帳號頁照舊有選單')
})

test('#3186 手機（手機框、真機）帳號卡沒有「…」選單；電腦寬版照舊有', async () => {
  assert.equal(await menuCount(narrowPanelProps(acctPage(''), { acctTab: 'accounts', phone: true })), 0)
  assert.equal(await menuCount({ layout: 'split', catKey: 'accounts' }), 1)
})
