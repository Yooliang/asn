import test from 'node:test'
import assert from 'node:assert/strict'
import { createAddDevice } from '../../ui/lib/account/add-device.mjs'
import { accountDeviceRows, rosterView } from '../../ui/lib/account/account-roster.mjs'
import { createQuotaReaders, quotaReadersView } from '../../ui/lib/account/quota-readers.mjs'
import { createSwitchTracker } from '../../ui/lib/account/switch-result.mjs'
import { latestCall } from '../../ui/lib/core/latest-call.mjs'
import { reorderDevice } from '../../ui/lib/device/device-order.mjs'
import { createReplaceFlow, newReplaceState } from '../../ui/lib/device/device-replace.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { NarrowProfile } from '../../ui/lib/roster/narrow-profile.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { cloudDeviceRow } from '../../ui/lib/settings/wide-device.mjs'
import { createRemoteUpdateFlow, remoteUpdatesFrom } from '../../ui/lib/update/remote-update-flow.mjs'
import { IDLE_POLL_MS } from '../../ui/lib/update/remote-update.mjs'
import { AsnDeviceList } from '../../ui/parts/device-list.mjs'
import { mountComponent } from '../helpers/render.mjs'

const settle = async (m, n = 6) => { for (let i = 0; i < n; i++) { await new Promise(r => setImmediate(r)); await m?.nextTick() } }
const held = () => { const list = []; return [() => new Promise((ok, no) => list.push({ ok, no })), list] }

test('#8714 我的名字：存好以前送出的那次讀取晚到，名字不會變回舊的，節點數照樣補上', async () => {
  const [info, reads] = held()
  const m = mountComponent(NarrowProfile, { api: { status: async () => ({ signed_in: true, email: 'a@example.com' }), accountInfo: info, setAccountName: async v => v }, st: { status: 'online', avSelf: 'x' } })
  try {
    await settle(m)
    const box = () => m.find('.m-form input[maxlength="40"]')
    await m.trigger(box(), 'input', { value: '新名字' })
    await m.trigger(box(), 'change')
    await settle(m)
    assert.equal(reads.length, 2, '還有一次沒回來，存好馬上再讀一次')
    reads[0].ok({ owner_name: '舊名字', node_count: 2, this_node_mine: true })
    await settle(m)
    assert.deepEqual([box().value, m.find('.m-who').textContent], ['新名字', '新名字'])
    reads[1].ok({ owner_name: '新名字', node_count: 2, this_node_mine: true })
    await settle(m)
    assert.deepEqual([box().value, m.find('.m-who').textContent], ['新名字', '新名字'])
    await m.trigger(box(), 'input', { value: '再改一次' })
    await m.trigger(box(), 'change')
    await settle(m)
    assert.equal(reads.length, 2, '沒有讀到一半的就不多讀')
  } finally { m.unmount() }
})

test('#8714 登入狀態：登入以前送出的那次晚到，不會變回還沒登入', async () => {
  const [status, reads] = held()
  let refresh
  const Seen = { ...NarrowProfile, setup: (...a) => { const out = NarrowProfile.setup(...a); refresh = out.refresh; return out } }
  const m = mountComponent(Seen, { api: { status, accountInfo: async () => ({ owner_name: '小明' }), setAccountName: async v => v }, st: { status: 'online', avSelf: 'x' } })
  try {
    await settle(m)
    const again = refresh()
    reads[1].ok({ signed_in: true, email: 'a@example.com' })
    await again
    reads[0].ok({ signed_in: false })
    await settle(m)
    assert.equal(m.find('.m-who').textContent, '小明')
  } finally { m.unmount() }
})

test('#8714 latestCall 的 renew：有一輪還沒回來才再讀，舊的那輪回來不套用', async () => {
  const [fetch, reads] = held(), got = []
  const load = latestCall({ fetch, apply: v => got.push(v), fail: e => got.push(e.message) })
  await load.renew()
  assert.equal(reads.length, 0)
  const first = load(), second = load.renew()
  reads[1].ok('新')
  await second
  reads[0].ok('舊')
  await first
  await load.renew()
  assert.deepEqual([reads.length, got], [2, ['新']])
})

test('#8714 新設備卡片：按了「兩台都留」，按之前送出的那次讀取晚到，卡片不會跳回來', async () => {
  const [candidates, reads] = held()
  const state = newReplaceState()
  const flow = createReplaceFlow({ state, log: () => {}, api: { candidates, dismiss: async () => {} } })
  const card = { cards: [{ node: 'N', name: '新電腦', platform: 'windows', candidates: [{ node: 'O', name: '舊電腦', last_seen: '2026-12-01T00:00:00Z' }] }] }
  const first = flow.load()
  reads[0].ok(card)
  await first
  assert.equal(flow.view().length, 1)
  const waking = flow.load(), keep = flow.dismiss('N')
  await settle()
  reads[2].ok({ cards: [] })
  assert.equal(await keep, true)
  reads[1].ok(card)
  await waking
  assert.equal(flow.view().length, 0)
})

test('#8714 雲端設備：改名以前送出的那次讀取晚到，名字不會變回舊的；讀不到時照樣說、登入狀態照記', async () => {
  const [list, reads] = held()
  const node = name => ({ nodes: [{ id: 'C', name, last_seen_at: '2026-12-28T00:00:00Z', online: true }] })
  const add = createAddDevice({ api: { list, rename: async () => {} }, status: async () => ({ signed_in: true }), copy: async () => {}, read: async () => '' })
  const first = add.load()
  await settle()
  reads[0].ok(node('舊名'))
  await first
  const poll = add.load()
  await settle()
  const saved = add.rename('C', '新名')
  await settle()
  reads[2].ok(node('新名'))
  assert.equal(await saved, true)
  reads[1].ok(node('舊名'))
  await poll
  assert.equal(add.state.rows[0].name, '新名')
  const bad = add.load()
  await settle()
  reads[3].no(new Error('network error'))
  await bad
  assert.deepEqual([add.state.signedIn, add.state.rows.length, add.state.listKind], [true, 1, 'fail'])
})

test('#8714 設備順序：不認得的目標排到最後，本機那一列照樣是第一', () => {
  assert.deepEqual(reorderDevice(['A', 'B', 'C'], 'A', 'W', true, { selfNode: 'H' }), ['B', 'C', 'A'])
  assert.deepEqual(reorderDevice(['A', 'B', 'C'], 'C', 'H', true, { selfNode: 'H' }), ['C', 'A', 'B'])
})

for (const layout of ['split', 'stack']) {
  test(`#8714 設備清單（${layout}）：還沒上線的雲端代理沒有把手，也不當落點；別的雲端代理照樣能拖`, () => {
    const d = o => ({ self: false, online: true, hidden: false, ...o })
    const devs = [d({ key: 'H', label: '家用機', self: true }), d({ key: 'A', label: '客廳' }), d({ key: 'C', label: '雲端', cloud: true }), cloudDeviceRow({ id: 'W', name: '新雲端', state: 'waiting' })]
    const m = mountComponent(AsnDeviceList, { layout, devs })
    try {
      const rows = m.findAll('li[data-dev]')
      assert.deepEqual(rows.map(r => Boolean(r.querySelector('.dv-grip, .m-dv-grip'))), [false, true, true, false])
      assert.deepEqual(rows.map(r => r.hasAttribute('data-still')), [false, false, false, true])
    } finally { m.unmount() }
  })
}

test('#8714 MiniMax：存的結果交回給表單，成功失敗、沒填、正忙都有；快照裡沒有金鑰', async () => {
  let down = true
  const ui = createQuotaReaders({ invoke: async () => { if (down) throw new Error('存不進去'); return { minimax: [{ email: 'a@example.com', has_key: true }], minimax_supported: true } }, log: () => {} })
  const tried = () => { const { n, ok } = quotaReadersView(ui.state).minimaxTry; return [n, ok] }
  await ui.addMinimax({ email: 'a@example.com', key: 'fake-key' })
  assert.deepEqual(tried(), [1, false])
  await ui.addMinimax({ email: 'a@example.com', key: '' })
  assert.deepEqual(tried(), [2, false])
  down = false
  const going = ui.addMinimax({ email: 'a@example.com', key: 'fake-key' })
  await ui.addMinimax({ email: 'b@example.com', key: 'fake-key' })
  assert.deepEqual([tried(), ui.state.minimaxTry.email], [[3, false], 'b@example.com'], '前一個還在存，第二個不送')
  await going
  assert.deepEqual([tried(), ui.state.minimaxTry.email], [[4, true], 'a@example.com'])
  assert.doesNotMatch(JSON.stringify(quotaReadersView(ui.state)), /fake-key/)
})

test('#8714 獨立設定視窗加 MiniMax 帳號：名單視窗還沒回來就先鎖住，只送一次；別的帳號的結果不算，沒存成放開再試', async () => {
  let st
  const quota = { grokInstalled: false, grok: false, agy: false, extra: false, extraDirs: [], confirm: '', busy: false, minimaxSupported: true, minimax: [], msg: '', status: {}, minimaxTry: null }
  const home = buildDeviceTree({ selfNode: 'H', friends: [{ id: 'H/x', node: 'H', agent: '阿華', status: 'idle', engine: 'claude' }], nodeOrder: ['H'], now: Date.now(), machines: { H: { platform: 'windows' } } })
  const m = mountComponent(SettingsPanel, V => ({ catKey: 'devices', meAv: '', dev: 'H', st: st = V.reactive({ devices: home, accounts: { allowSwitch: true, msg: '' }, quotaReaders: quota, known: { peers: [] } }) }))
  try {
    await settle(m)
    await m.trigger(m.find('[data-reader="minimax"] button'), 'click')
    const form = () => m.find('form.dv-mm'), [mail, key] = [...form().querySelectorAll('input')], button = () => form().querySelector('button')
    await m.trigger(mail, 'input', { value: 'a@example.com' })
    await m.trigger(key, 'input', { value: 'fake-key' })
    const sent = () => m.emitted('act').filter(a => a[0] === 'quota-mm-add').length
    await m.trigger(form(), 'submit')
    await m.trigger(form(), 'submit')
    assert.deepEqual([sent(), button().disabled], [1, true])
    st.quotaReaders = { ...quota, minimaxTry: { n: 1, email: 'b@example.com', ok: true } }
    await settle(m)
    assert.deepEqual([key.value, button().disabled], ['fake-key', true])
    st.quotaReaders = { ...quota, minimaxTry: { n: 2, email: 'a@example.com', ok: false } }
    await settle(m)
    assert.deepEqual([key.value, button().disabled], ['fake-key', false])
    await m.trigger(form(), 'submit')
    assert.equal(sent(), 2)
  } finally { m.unmount() }
})

test('#8714 換帳號：等過頭的那句，清單對上了才清；沒對上留著，再按一次以新的為準', async () => {
  let inUse = false
  const state = {}
  const tracker = createSwitchTracker({ state, sleep: async () => {}, now: (t => () => (t += 20_000))(0), setTimer: () => {} })
  const press = fail => tracker.press({ key: 'k', label: '公司電腦', run: async () => (fail ? { ok: false, fail } : { ok: true }), synced: () => inUse })
  await press({ code: 'timeout', status: 'pending' })
  tracker.settle()
  assert.equal(state.k.phase, 'waiting')
  inUse = true
  tracker.settle()
  assert.equal(state.k, undefined)
  inUse = false
  await press()
  assert.equal(state.k.phase, 'waiting', '送成功但清單還沒換過去')
  await press({ status: 'denied' })
  inUse = true
  tracker.settle()
  assert.equal(state.k.phase, 'fail', '沒同意的原因不能被清掉')
})

const AT = '2026-12-28T10:00:00Z', NEXT = '2026-12-28T10:05:00Z', NOW = Date.parse('2026-12-28T10:06:00Z')
const cards = ({ listAt, list, repAt, rep, listed = ['a@x.test', 'b@x.test'] }) => {
  const roster = { now: NEXT, accounts: ['a@x.test', 'b@x.test'].map(m => ({ vendor: 'claude', account: m, plan: 'max', windows: [], nodes: listed.includes(m) ? [{ node: 'W', current: m === list, reported_at: listAt }] : [] })) }
  const devices = buildDeviceTree({
    selfNode: 'H', now: NOW, roster, nodeOrder: ['H', 'W'],
    friends: [{ id: 'W/x', node: 'W', agent: '阿華', status: 'idle', engine: 'claude' }], asn: { W: [{ version: '0.4.0', status: 'online' }] },
    reports: { W: { error: '', asnOnline: true, reportedAt: repAt, readAt: NOW, accounts: ['a@x.test', 'b@x.test'].map(email => ({ vendor: 'claude', email, plan: 'max', current: email === rep })) } },
  })
  return rosterView(roster).vendors[0].accounts.filter(a => accountDeviceRows(devices, 'claude', a.account, a.usedOn, { now: NOW }).find(r => r.node === 'W')?.current).map(a => a.account)
}

test('#8714 同一台只有一張帳號卡寫「使用中」：清單和那台的回報，哪個新聽哪個', () => {
  assert.deepEqual(cards({ listAt: NEXT, list: 'b@x.test', repAt: AT, rep: 'a@x.test' }), ['b@x.test'], '清單比較新')
  assert.deepEqual(cards({ listAt: AT, list: 'a@x.test', repAt: '2026-12-28T10:05:00.120Z', rep: 'b@x.test' }), ['b@x.test'], '那台的回報比較新')
  assert.deepEqual(cards({ listAt: NEXT, list: 'b@x.test', repAt: AT, rep: 'a@x.test', listed: ['b@x.test'] }), ['b@x.test'], '舊帳號已經不在那台')
  assert.deepEqual(cards({ listAt: NEXT, list: 'b@x.test', repAt: '2026-12-28T10:05:00.120Z', rep: 'b@x.test' }), ['b@x.test'], '同一次回報')
  assert.deepEqual(cards({ listAt: undefined, list: 'b@x.test', repAt: AT, rep: 'a@x.test' }), ['a@x.test', 'b@x.test'], '舊後台沒帶時間，照原本的')
})

test('#8714 別台更新：獨立設定視窗看名單視窗那份，按更新請名單視窗送，開著時每五分鐘請它再讀一次', () => {
  const sent = [], timers = []
  let snap
  const far = remoteUpdatesFrom({ state: () => snap, send: c => sent.push(c), setTimer: (f, ms) => { timers.push({ f, ms }); return timers.length }, clearTimer: id => { timers[id - 1].off = true } })
  assert.deepEqual(far.state(), { mine: {}, errs: {}, unread: false })
  snap = { mine: { W: { state: 'pending', detail: '' } }, errs: {}, unread: true }
  assert.equal(far.state(), snap)
  far.request('W')
  far.look()
  assert.equal(timers[0].ms, IDLE_POLL_MS)
  timers[0].f()
  far.idle()
  assert.deepEqual(sent, [{ op: 'remote-update', node: 'W' }, { op: 'remote-update-look' }, { op: 'remote-update-look', again: true }])
  assert.deepEqual(timers.map(t => t.off === true), [true, true])
})

test('#8714 別台更新的狀態：讀不到要記得，讀到了就收掉', async () => {
  let down = true
  const logged = []
  const flow = createRemoteUpdateFlow({ mine: { value: {} }, errs: {}, errorText: String, isHidden: () => true, log: (...a) => logged.push(a.join(' ')), api: { remoteStatus: async () => { if (down) throw new Error('連不上'); return { nodes: [{ id: 'W', update: null }] } } } })
  await flow.look()
  assert.deepEqual([flow.state().unread, logged.length], [true, 1])
  down = false
  await flow.look()
  assert.deepEqual(flow.state(), { mine: { W: null }, errs: {}, unread: false })
})
