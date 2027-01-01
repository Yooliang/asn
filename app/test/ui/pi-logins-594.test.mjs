import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPiLogins, PI_LOGIN_NAMES, PI_LOGIN_TEXT as T, piLoginLost, piLoginRows, piLoginStates } from '../../ui/lib/account/pi-logins.mjs'
import { VENDOR_LOGIN_GIVE_UP_MS, VENDOR_LOGIN_POLL_MS } from '../../ui/lib/launch/vendor-login.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

const REPLY = [
  { provider: 'anthropic', state: 'ready' }, { provider: 'openai-codex', state: 'ready' }, { provider: 'openai', state: 'not_ready' }, { provider: 'xai', state: 'not_ready' },
  { provider: 'google', state: 'unknown' }, { provider: 'deepseek', state: 'ready' }, { provider: 'minimax', state: 'not_ready' }, { provider: 'qwen', state: 'missing' },
]
let made = 0
const pi = (name, model, over = {}) => ({ name, partner_id: `p_${String(++made).padStart(20, '0')}`, engine: 'pi', model, status: 'login-required', kind: 'interactive', ...over })
const roster = (...members) => buildFriends(members.map(([id, ...agents]) => ({ id, agents })), { selfNode: 'H', selfName: '這台' })
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)) }

test('#594 pi 登入：這版沒有的那家不列，查不到的照實寫，壞資料不當成已登入', () => {
  const states = piLoginStates(REPLY)
  assert.deepEqual(states, { anthropic: 'in', 'openai-codex': 'in', openai: 'out', xai: 'out', google: 'unknown', deepseek: 'in', minimax: 'out' })
  assert.deepEqual(piLoginStates([null, { provider: 'constructor', state: 'ready' }, { provider: 'xai', state: 'toString' }, { state: 'ready' }]), {})
  assert.deepEqual(piLoginStates('ready'), {})
  assert.deepEqual(piLoginRows(states).map(r => r.provider), ['anthropic', 'openai-codex', 'deepseek', 'openai', 'xai', 'minimax', 'google'], '已登入的排前面')
})

test('#594 pi 登入：只有正在用那一家的夥伴失效才標失效，排最前面，不受 pi 回報已登入影響', () => {
  const held = piLoginLost(roster(
    ['H', pi('小派', 'anthropic/claude-opus-5'), pi('阿派', 'anthropic/claude-sonnet-5'), pi('閒的', 'deepseek/deepseek-chat', { status: 'idle' }), pi('不是 pi', 'openai/gpt-5', { engine: 'codex' }), pi('沒寫哪家', 'gpt-5'), pi('怪名', '<b>/x'), pi('別家', 'openrouter/deepseek/deepseek-chat')],
    ['M', pi('別台', 'xai/grok-4')],
  ), 'H')
  assert.deepEqual(Object.values(held), [{ provider: 'anthropic', name: '小派' }, { provider: 'anthropic', name: '阿派' }, { provider: 'openrouter', name: '別家' }])
  const lost = { anthropic: ['小派', '阿派'], openrouter: ['別家'] }
  const rows = piLoginRows(piLoginStates(REPLY), lost)
  assert.deepEqual(rows.slice(0, 2), [
    { provider: 'anthropic', label: 'Anthropic（Claude）', state: 'lost', partners: ['小派', '阿派'] },
    { provider: 'openrouter', label: 'openrouter', state: 'lost', partners: ['別家'] },
  ])
  assert.deepEqual(rows.filter(r => r.state === 'in').map(r => r.provider), ['openai-codex', 'deepseek'])
})

const rig = (over = {}) => {
  const timers = [], asked = [], logs = []
  let now = 0, reply = REPLY, opened = 0
  const ui = createPiLogins({
    providers: async force => { asked.push(force); if (reply instanceof Error) throw reply; return reply },
    login: async () => { opened += 1 }, log: (...a) => logs.push(a), now: () => now,
    setTimer: (fn, ms) => timers.push({ fn, ms }), clearTimer: id => { timers[id - 1] = null }, ...over,
  })
  return { ui, asked, logs, timers, opened: () => opened, say: v => { reply = v }, see: (...agents) => ui.see(roster(['H', ...agents]), 'H'), tick: async ms => { now += ms; const run = timers.splice(0).filter(Boolean); for (const x of run) x.fn(); await settle() } }
}
const stateOf = (ui, p) => ui.view().rows.find(r => r.provider === p)?.state

test('#594 pi 登入：開視窗後看到登入完成就停下來，不再一直問', async () => {
  const r = rig()
  await r.ui.show()
  assert.deepEqual(r.asked, [false], '打開先用剛查過的')
  await r.ui.open('xai')
  await settle()
  assert.equal(r.opened(), 1)
  assert.equal(r.ui.view().asked, 'xai')
  r.say(REPLY.map(x => (x.provider === 'xai' ? { ...x, state: 'ready' } : x)))
  await r.tick(VENDOR_LOGIN_POLL_MS.here)
  assert.equal(stateOf(r.ui, 'xai'), 'in')
  assert.equal(r.ui.view().asked, '')
  const n = r.asked.length
  await r.tick(VENDOR_LOGIN_POLL_MS.here)
  assert.equal(r.asked.length, n)
  assert.ok(r.asked.slice(1).every(f => f === true), '等登入的時候要真的重查')
})

test('#594 pi 登入：已登入的不開；等太久改請人按重新檢查；離開這一頁就不再查', async () => {
  const r = rig()
  await r.ui.show()
  await r.ui.open('anthropic')
  await r.ui.open('nobody')
  assert.equal(r.opened(), 0)
  await r.ui.open('minimax')
  await settle()
  await r.tick(VENDOR_LOGIN_GIVE_UP_MS)
  assert.equal(r.ui.view().gaveUp, true)
  void r.ui.recheck()
  await settle()
  assert.equal(r.ui.view().gaveUp, false)
  r.ui.leave()
  const n = r.asked.length
  await r.tick(VENDOR_LOGIN_POLL_MS.here)
  assert.deepEqual([r.asked.length, r.ui.view().asked], [n, ''])
})

test('#594 pi 登入：視窗正在開的時候再按，不會開第二個', async () => {
  let ready = null, opened = 0
  const r = rig({ login: () => { opened += 1; return new Promise(ok => { ready = ok }) } })
  await r.ui.show()
  void r.ui.open('xai')
  void r.ui.open('minimax')
  await settle()
  assert.deepEqual([opened, r.ui.view().opening], [1, 'xai'])
  ready()
  await settle()
  assert.equal(r.ui.view().asked, 'xai')
  r.ui.leave()
})

test('#594 pi 登入：失效的那家等夥伴回得了信才算好，正在試的時候不算，不拿 pi 說的已登入當作好了', async () => {
  const r = rig()
  const who = pi('小派', 'anthropic/claude-opus-5')
  r.see(who)
  await r.ui.show()
  await r.ui.open('anthropic')
  await settle()
  await r.tick(VENDOR_LOGIN_POLL_MS.here)
  assert.deepEqual([r.opened(), stateOf(r.ui, 'anthropic'), r.ui.view().asked, r.asked.length], [1, 'lost', 'anthropic', 1])
  r.see({ ...who, status: 'busy' })
  assert.deepEqual([stateOf(r.ui, 'anthropic'), r.ui.view().asked], ['lost', 'anthropic'], '收到信正在試，還不知道好了沒')
  r.see(who)
  assert.equal(stateOf(r.ui, 'anthropic'), 'lost')
  await r.tick(VENDOR_LOGIN_GIVE_UP_MS)
  r.see({ ...who, status: 'idle' })
  assert.deepEqual([stateOf(r.ui, 'anthropic'), r.ui.view().asked, r.ui.view().gaveUp], ['in', '', false], '超過五分鐘才好，也要把教學收掉')
})

test('#594 pi 登入：失效之後換模型，還是怪原本那一家；換好開始做事就不怪新的那家', () => {
  const r = rig()
  const who = pi('小派', 'anthropic/claude-opus-5')
  r.see(who)
  r.see({ ...who, model: 'deepseek/deepseek-chat' })
  assert.deepEqual(r.ui.view().rows.map(x => [x.provider, x.state]), [['anthropic', 'lost']])
  r.see({ ...who, model: 'deepseek/deepseek-chat', status: 'busy' })
  assert.deepEqual(r.ui.view().rows, [])
})

test('#594 pi 登入：自己按重新檢查一定真的查，等登入的時候也一樣；再打開這一頁不留上次的教學', async () => {
  const r = rig()
  r.see(pi('小派', 'anthropic/claude-opus-5'))
  await r.ui.show()
  await r.ui.open('anthropic')
  await settle()
  r.say(REPLY.map(x => (x.provider === 'openai' ? { ...x, state: 'ready' } : x)))
  await r.ui.recheck()
  assert.deepEqual([stateOf(r.ui, 'openai'), r.ui.view().asked], ['in', 'anthropic'])
  await r.ui.show()
  assert.equal(r.ui.view().asked, '')
})

test('#594 pi 登入：自動查還沒回來時按重新檢查，等它回來再查一次；自動查的時候按鈕不變灰', async () => {
  let give = null
  let n = 0
  const r = rig({ providers: () => { n += 1; return new Promise(ok => { give = ok }) } })
  void r.ui.show(); give(REPLY); await settle()
  await Promise.all([r.ui.open('xai')])
  assert.deepEqual([n, r.ui.view().reading], [2, false])
  void r.ui.recheck()
  assert.equal(r.ui.view().reading, true)
  give(REPLY); await settle()
  assert.deepEqual([n, r.ui.view().reading], [3, true], '那是按之前就送出去的，不能當作這次的結果')
  give(REPLY.map(x => (x.provider === 'xai' ? { ...x, state: 'ready' } : x))); await settle()
  assert.deepEqual([stateOf(r.ui, 'xai'), r.ui.view().reading], ['in', false])
})

test('#594 pi 登入：查不到、視窗開不起來都要說，原文進記錄，舊的狀態留著', async () => {
  const r = rig({ login: async () => { throw new Error('spawn EACCES') }, errorText: () => '沒有權限' })
  await r.ui.show()
  r.say(new Error('exit 3'))
  await r.ui.recheck()
  assert.equal(r.ui.view().failed, true)
  assert.equal(stateOf(r.ui, 'anthropic'), 'in')
  r.say(REPLY.map(x => ({ ...x, state: 'unknown' })))
  await r.ui.recheck()
  assert.equal(r.ui.view().failed, true, '全部查不到也算沒查到')
  assert.equal(stateOf(r.ui, 'anthropic'), 'in', '全部查不到也不蓋掉上次查到的')
  await r.ui.open('xai')
  assert.match(r.ui.view().error, /沒有權限/)
  assert.ok(JSON.stringify(r.logs.map(l => l.map(String))).includes('exit 3') && r.logs.some(l => String(l[1]).includes('EACCES')))
})

const device = (over = {}) => withIdentity({ key: 'H', label: '家用機', self: true, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [], ...over })
const ACCT = { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', allowSwitch: true, remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } }
const KNOWN = { ownFp: '', qr: null, busy: false, peers: [], error: '', renameError: '' }
const page = async (piLogins, look, dev = device()) => {
  const m = mountComponent(SettingsPanel, () => ({ st: { devices: [dev], accounts: ACCT, known: KNOWN, piLogins }, meAv: '', catKey: 'devices', dev: dev.key }))
  try {
    await m.trigger(m.find('.dv-auth-tab'), 'click')
    await look(m, m.find('[data-vendor="pi"]'))
  } finally { m.unmount() }
}
const view = (over = {}) => ({ rows: piLoginRows(piLoginStates(REPLY), { anthropic: ['小派'] }), reading: false, failed: false, opening: '', asked: '', error: '', gaveUp: false, ...over })

test('#594 授權分頁：這台有 pi 就一家一列，失效和沒登入的有按鈕，已登入的沒有', async () => {
  await page(view(), async (m, box) => {
    const rows = [...box.querySelectorAll('[data-provider]')]
    const seen = Object.fromEntries(rows.map(r => [r.dataset.provider, [r.dataset.state, r.querySelector('button')?.textContent ?? '']]))
    assert.deepEqual(seen, { anthropic: ['lost', T.relogin], 'openai-codex': ['in', ''], deepseek: ['in', ''], openai: ['out', T.login], xai: ['out', T.login], minimax: ['out', T.login], google: ['unknown', ''] })
    assert.ok(rows[0].textContent.includes(T.lost('小派')))
    await m.trigger(rows[0].querySelector('button'), 'click')
    await m.trigger([...box.querySelectorAll('button')].at(-1), 'click')
    assert.deepEqual(m.emitted('act').filter(a => a[0].startsWith('pi-logins')), [['pi-logins-read'], ['pi-logins-open', 'anthropic'], ['pi-logins-recheck']].map(a => (a.length === 1 ? [a[0], undefined] : a)))
  })
})

test('#594 授權分頁：開視窗之後教他打什麼；失效的另外講什麼時候恢復', async () => {
  await page(view({ asked: 'xai' }), (m, box) => {
    const row = box.querySelector('[data-provider="xai"]')
    assert.ok(row.textContent.includes('/login') && row.textContent.includes(T.watching) && !row.textContent.includes(T.afterLost))
    assert.equal(row.querySelector('button').textContent, T.again)
  })
  await page(view({ asked: 'anthropic' }), (m, box) => {
    const row = box.querySelector('[data-provider="anthropic"]')
    assert.ok(row.textContent.includes('/login') && row.textContent.includes(T.afterLost) && !row.textContent.includes(T.watching))
  })
  await page(view({ asked: 'xai', error: '視窗沒開' }), (m, box) => {
    assert.ok(box.querySelector('[data-provider="xai"] .asn-status.k-fail').textContent.includes('視窗沒開'))
  })
})

test('#594 授權分頁：沒裝 pi、別台電腦都沒有這一塊', async () => {
  await page(null, m => assertNoEl(m, '[data-vendor="pi"]', '沒裝 pi'))
  await page(view(), m => assertNoEl(m, '[data-vendor="pi"]', '別台電腦'), device({ key: 'M', self: false }))
})

test('#594 pi 登入：查的那一步當場丟錯，改好之後重新檢查照樣會查', async () => {
  let asked = 0
  const r = rig({ providers: () => { asked += 1; if (asked === 1) throw new Error('當場壞掉'); return REPLY } })
  await r.ui.show()
  assert.equal(r.ui.view().failed, true)
  await r.ui.recheck()
  assert.deepEqual([asked, r.ui.view().failed, stateOf(r.ui, 'anthropic')], [2, false, 'in'])
})

test('#594 pi 登入：電腦端會查的每一家都有名字，不會多一家卻不顯示', () => {
  const rust = readFileSync(new URL('../../src-tauri/src/vendors/pi/pi_models.rs', import.meta.url), 'utf8')
  const known = [.../pub const KNOWN_PROVIDERS: \[&str; \d+\] = \[([^\]]+)\]/.exec(rust)[1].matchAll(/"([^"]+)"/g)].map(m => m[1])
  assert.deepEqual(Object.keys(PI_LOGIN_NAMES).sort(), known.sort())
})
