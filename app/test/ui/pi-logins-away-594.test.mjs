import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPiLogins, PI_LOGIN_TEXT as T, piLoginsAway } from '../../ui/lib/account/pi-logins.mjs'
import { splitMachines } from '../../ui/lib/device/remote-machines.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

const id = n => `p_${String(n).padStart(20, '0')}`
const pi = (n, name, model, status) => ({ name, partner_id: id(n), engine: 'pi', model, status, kind: 'interactive' })
const roster = (...members) => buildFriends(members.map(([node, ...agents]) => ({ id: node, agents })), { selfNode: 'H', selfName: '這台' })
const MODELS = [{ provider: 'deepseek', model: 'deepseek-chat' }, { provider: 'anthropic', model: 'claude-opus-5' }, { provider: 'anthropic', model: 'claude-sonnet-5' }, { provider: 'my-own-server', model: 'x' }]
const launchers = models => splitMachines({ machines: [{ node: 'M', platform: 'windows', online: true, launcher: { profiles: [{ id: 'pi' }], cwd_allow: [], ...(models ? { pi_models: models } : {}) } }] }).launchers
const short = box => Object.fromEntries(Object.entries(box).map(([n, v]) => [n, v.rows.map(r => `${r.provider} ${r.state}`)]))

test('#594 別台的 pi 登入：照那台回報的型號看登入了哪幾家，沒登入的不猜；沒回報就沒有這一塊', () => {
  const ui = createPiLogins({ providers: async () => [], login: async () => {} })
  assert.deepEqual(short(ui.away(launchers(MODELS))), { M: ['anthropic in', 'deepseek in'] })
  assert.deepEqual(ui.away(launchers(null)), {})
  assert.deepEqual(ui.away(undefined), {})
  assert.equal(piLoginsAway([{ provider: 'constructor', model: 'x' }]), null)
})

test('#594 別台的 pi 登入：那台的夥伴失效就標失效，正在試不算好；各台分開，不混到這台', () => {
  const ui = createPiLogins({ providers: async () => [], login: async () => {} })
  const see = status => ui.see(roster(['H', pi(1, '小吉', 'xai/grok-4', 'login-required')], ['M', pi(2, '小派', 'anthropic/claude-opus-5', status)], ['K', pi(3, '小卡', 'deepseek/deepseek-chat', 'login-required')]), 'H')
  see('login-required')
  assert.deepEqual(short(ui.away(launchers(MODELS))), { M: ['anthropic lost', 'deepseek in'], K: ['deepseek lost'] })
  assert.deepEqual(ui.away(launchers(MODELS)).M.rows[0].partners, ['小派'])
  assert.deepEqual(ui.view().rows.map(r => `${r.provider} ${r.state}`), ['xai lost'])
  see('busy')
  assert.deepEqual(short(ui.away(launchers(MODELS))).M, ['anthropic lost', 'deepseek in'])
  see('idle')
  assert.deepEqual(short(ui.away(launchers(MODELS))).M, ['anthropic in', 'deepseek in'])
})

const device = over => withIdentity({ label: '辦公室', self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [], ...over })
const ACCT = { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', allowSwitch: true, remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } }
const KNOWN = { ownFp: '', qr: null, busy: false, peers: [], error: '', renameError: '' }
const page = async (dev, piLoginsAwayMap, look) => {
  const m = mountComponent(SettingsPanel, () => ({ st: { devices: [dev], accounts: ACCT, known: KNOWN, piLogins: null, piLoginsAway: piLoginsAwayMap }, meAv: '', catKey: 'devices', dev: dev.key }))
  try {
    await m.trigger(m.find('.dv-auth-tab'), 'click')
    await look(m)
  } finally { m.unmount() }
}

test('#594 別台的授權分頁：只看得到狀態，沒有登入和重新檢查，寫要到那台操作；也不去查這台的 pi', async () => {
  const away = { M: piLoginsAway(MODELS, { f: { provider: 'anthropic', name: '小派' } }) }
  await page(device({ key: 'M' }), away, m => {
    const box = m.find('[data-vendor="pi"]')
    assert.deepEqual([...box.querySelectorAll('[data-provider]')].map(r => [r.dataset.provider, r.dataset.state]), [['anthropic', 'lost'], ['deepseek', 'in']])
    assert.ok(box.textContent.includes(T.away) && box.textContent.includes(T.lost('小派')))
    assert.equal(box.querySelectorAll('button').length, 0)
    assert.deepEqual((m.emitted('act') ?? []).filter(a => a[0].startsWith('pi-logins')), [])
  })
  await page(device({ key: 'K' }), away, m => assertNoEl(m, '[data-vendor="pi"]', '沒回報的那台'))
  await page(device({ key: 'M', self: true }), away, m => assertNoEl(m, '[data-vendor="pi"]', '這台用自己查的'))
})
