import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPiLogins, PI_LOGIN_TEXT as T, piLoginsAway } from '../../ui/lib/account/pi-logins.mjs'
import { CLOSED_REASONS } from '../../ui/lib/partner/partner-ops.mjs'
import { splitMachines } from '../../ui/lib/device/remote-machines.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

const id = n => `p_${String(n).padStart(20, '0')}`
const pi = (n, name, model, status) => ({ name, partner_id: id(n), engine: 'pi', model, status, kind: 'interactive' })
const roster = (...members) => buildFriends(members.map(([node, ...agents]) => ({ id: node, agents })), { selfNode: 'H', selfName: '這台' })
const MODELS = [{ provider: 'deepseek', model: 'deepseek-chat' }, { provider: 'anthropic', model: 'claude-opus-5' }, { provider: 'anthropic', model: 'claude-sonnet-5' }, { provider: 'my-own-server', model: 'x' }]
const LAUNCHER = models => ({ profiles: [{ id: 'pi' }], cwd_allow: [], ...(models ? { pi_models: models } : {}) })
const launchers = models => splitMachines({ machines: [{ node: 'M', platform: 'windows', online: true, launcher: LAUNCHER(models) }] }).launchers
const short = box => Object.fromEntries(Object.entries(box).map(([n, v]) => [n, v.rows.map(r => `${r.provider} ${r.state}`)]))

test('#594 別台的 pi 登入：照那台回報的型號看登入了哪幾家，沒登入的不猜；沒裝 pi 就沒有這一塊', () => {
  const ui = createPiLogins({ providers: async () => [], login: async () => {} })
  assert.deepEqual(short(ui.away(launchers(MODELS))), { M: ['anthropic in', 'deepseek in'] })
  assert.deepEqual(ui.away(launchers(null)), { M: { rows: [], listed: false } }, '裝了 pi 但沒有清單：不當成沒有 pi')
  assert.deepEqual(ui.away({ M: { profiles: [{ id: 'claude' }], cwd_allow: [] }, K: null }), {})
  assert.deepEqual(ui.away(undefined), {})
  assert.deepEqual(piLoginsAway(LAUNCHER([{ provider: 'constructor', model: 'x' }])).rows, [])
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

test('#594 別台的 pi 登入：那台沒開放遠端開夥伴就沒有清單，有 pi 夥伴的要寫出那台回報的原因', () => {
  const ui = createPiLogins({ providers: async () => [], login: async () => {} })
  const see = status => ui.see(roster(['H'], ['M', pi(2, '小派', 'anthropic/claude-opus-5', status)], ['K', { name: '小克', partner_id: id(3), engine: 'claude', status: 'idle', kind: 'interactive' }]), 'H')
  const closed = splitMachines({ machines: ['M', 'K'].map(node => ({ node, platform: 'windows', online: true, launcher: null, launch_closed_reason: CLOSED_REASONS.noConsent })) })
  const of = () => ui.away(closed.launchers, closed.machines)
  see('idle')
  assert.deepEqual(of(), { M: { rows: [], listed: false, closed: CLOSED_REASONS.noConsent } }, '沒有 pi 夥伴的那台看不出有沒有裝 pi，不寫')
  see('login-required')
  assert.deepEqual(short(of()), { M: ['anthropic lost'] })
  assert.equal(T.awayNote(of().M, true), `看不到這台電腦的 pi 登入了哪幾家，那台現在沒有回報：${CLOSED_REASONS.noConsent}`)
  assert.equal(ui.away(launchers(MODELS), closed.machines).M.closed, undefined, '有清單就看清單')
  assert.deepEqual(ui.away({}, {}).M.closed, undefined, '還沒讀到回報，不猜是沒開放')
})

const device = over => withIdentity({ label: '辦公室', self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [], ...over })
const ACCT = { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', allowSwitch: true, remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } }
const KNOWN = { ownFp: '', qr: null, busy: false, peers: [], error: '', renameError: '' }
const page = async (dev, of, look, failed = false) => {
  const m = mountComponent(SettingsPanel, () => ({ st: { devices: [dev], accounts: ACCT, known: KNOWN, piLogins: null, piLoginsAway: { of, failed } }, meAv: '', catKey: 'devices', dev: dev.key }))
  try {
    await m.trigger(m.find('.dv-auth-tab'), 'click')
    await look(m)
  } finally { m.unmount() }
}

test('#594 別台的授權分頁：只看得到狀態，沒有登入和重新檢查，寫要到那台操作；也不去查這台的 pi', async () => {
  const away = { M: piLoginsAway(LAUNCHER(MODELS), { f: { provider: 'anthropic', name: '小派' } }) }
  await page(device({ key: 'M' }), away, m => {
    const box = m.find('[data-vendor="pi"]')
    assert.deepEqual([...box.querySelectorAll('[data-provider]')].map(r => [r.dataset.provider, r.dataset.state]), [['anthropic', 'lost'], ['deepseek', 'in']])
    assert.ok(box.textContent.includes(T.awayNote({ listed: true }, true)) && box.textContent.includes(T.lost('小派')))
    assert.equal(box.querySelectorAll('button').length, 0)
    assert.deepEqual((m.emitted('act') ?? []).filter(a => a[0].startsWith('pi-logins')), [])
  })
  await page(device({ key: 'K' }), away, m => assertNoEl(m, '[data-vendor="pi"]', '沒回報的那台'))
  await page(device({ key: 'M', self: true }), away, m => assertNoEl(m, '[data-vendor="pi"]', '這台用自己查的'))
  await page(device({ key: 'H', self: true }), {}, m => assertNoEl(m, '[data-vendor="pi"]', '讀不到別台的回報，跟這台無關'), true)
})

test('#594 別台的授權分頁：離線、沒有清單、讀不到，各說一句，不會變成已登入或整塊不見', async () => {
  const said = [], LOST = { f: { provider: 'anthropic', name: '小派' } }
  const write = m => {
    assert.ok(!m.find('[data-vendor="pi"]').textContent.includes('重新檢查'), '別台沒有這顆鈕，不能叫人去按')
    said.push(`${m.find('[data-vendor="pi"] small').textContent}${m.findAll('[data-vendor="pi"] [data-provider]').map(r => r.dataset.state)}`)
  }
  const listed = { M: piLoginsAway(LAUNCHER(MODELS)) }
  await page(device({ key: 'M', online: false }), listed, write)
  await page(device({ key: 'M' }), { M: piLoginsAway(null, LOST) }, write)
  await page(device({ key: 'M' }), {}, write, true)
  await page(device({ key: 'M' }), listed, write, true)
  await page(device({ key: 'M' }), { M: piLoginsAway(null, LOST) }, write, true)
  await page(device({ key: 'M' }), { M: piLoginsAway(null, LOST, CLOSED_REASONS.noCwd) }, write)
  assert.deepEqual(said, [
    '離線，看不到狀態。',
    '看不到這台電腦的 pi 登入了哪幾家：可能都還沒登入，或那台還在查。lost',
    '讀不到這台電腦的回報，不知道 pi 登入了哪幾家。等一下會自動再讀。',
    `${T.awayNote({ listed: true }, true)}in,in`,
    '讀不到這台電腦的回報，不知道 pi 登入了哪幾家。等一下會自動再讀。lost',
    `看不到這台電腦的 pi 登入了哪幾家，那台現在沒有回報：${CLOSED_REASONS.noCwd}lost`,
  ])
})
