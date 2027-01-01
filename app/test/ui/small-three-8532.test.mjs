import { test } from 'node:test'
import assert from 'node:assert/strict'
import { host, makeHost, setHost } from '../../ui/lib/core/host.mjs'
import { updateApi } from '../../ui/lib/core/tauri.mjs'
import { plainMessage } from '../../ui/lib/notice/plain-errors.mjs'
import { createRemoteUpdateFlow } from '../../ui/lib/update/remote-update-flow.mjs'
import { remoteUpdateButton } from '../../ui/lib/update/remote-update.mjs'
import { useDeviceUpdate } from '../../ui/lib/update/device-update.mjs'
import { initialReleases, loadReleases, stampReleases } from '../../ui/lib/update/releases.mjs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { AsnNotifyPanel, notifyItems } from '../../ui/parts/notify-panel.mjs'
import { bindShellEvents } from '../../ui/lib/mobile/shell-events.mjs'
import { FG_RENEW_MS } from '../../ui/lib/mobile/foreground-report.mjs'
import { PUSH_UNREGISTER_MS } from '../../ui/lib/mobile/mobile-push.mjs'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'
import { createPhonePush } from '../../ui/pages/list/phone-push.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createRowKeeper } from '../../ui/lib/roster/keep-rows.mjs'
import { usePaneUsage, USAGE_TICK_MS } from '../../ui/lib/chat/chatpane/pane-usage.mjs'
import { fid, PID } from '../fake-relay.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const SOON = '剛剛更新失敗，請稍候一分鐘再試'
const OFF = '電腦上的 ASN 目前沒有開著，等它上線再試'
const RELEASES = [{ version: '0.4.19', date: '2026-12-26', lines: ['x'], platforms: ['官網'] }]

function updateRig(status) {
  const be = { status, refuse: '' }
  const invoke = async cmd => {
    if (cmd === 'update_remote_status') { if (be.down) throw new Error('連不上後台，請檢查網路'); return { nodes: [{ id: 'Q', update: be.status }, { id: 'R', update: null }] } }
    if (cmd === 'update_remote_request') { if (be.refuse) throw be.refuse; return {} }
    if (cmd === 'site_releases') return RELEASES
    throw new Error(`command ${cmd} not found`)
  }
  const mine = { value: {} }, errs = {}, logged = []
  const old = host
  setHost(makeHost({ core: { invoke } }))
  const flow = createRemoteUpdateFlow({ mine, errs, errorText: plainMessage, isHidden: () => false, api: updateApi, setTimer: () => 1, clearTimer: () => {}, log: (...a) => logged.push(a.join(' ')) })
  const releases = { entries: RELEASES }
  const button = () => remoteUpdateButton({ mine: mine.value, node: 'Q', version: '0.4.1', releases, platform: 'windows', localErr: errs.Q })
  return { be, flow, errs, logged, button, done: () => setHost(old) }
}
const failed = detail => ({ state: 'failed', detail, at: 't1' })

test('#8532 更新失敗一分鐘內按重試：名單的鈕說這次的原因，不是上一次的', async t => {
  const r = updateRig(failed('下載或驗簽失敗')); t.after(r.done)
  await r.flow.refresh()
  assert.equal(r.button().title, '下載或驗簽失敗')
  r.be.refuse = SOON
  await r.flow.request('Q')
  assert.equal(r.button().title, SOON)
  assert.equal(r.button().tone, 'err')
  assert.equal(r.button().busy, false)
  for (let i = 0; i < 3; i++) await r.flow.refresh()
  assert.equal(r.button().title, SOON, '後台還是同一筆失敗，這次的原因留著')
  assert.equal(r.logged.length, 1, '同一筆失敗不重複記')
})

test('#8532 按下去那台離線：鈕上的字也變了，不用停在上面才知道沒送出去', async t => {
  const r = updateRig(null); t.after(r.done)
  await r.flow.refresh()
  assert.equal(r.button().label, '更新')
  r.be.refuse = OFF
  await r.flow.request('Q')
  assert.deepEqual([r.button().label, r.button().title], ['沒有送出，重試', OFF])
  r.be.refuse = ''; r.be.status = { state: 'pending', detail: '' }
  await r.flow.request('Q')
  assert.equal(r.button().label, '已送出更新要求')
  assert.equal(r.errs.Q, '')
})

test('#8532 後台的狀態真的變了，按下去那次的原因就收掉：別處送出的更新做完、又失敗，都看新的', async t => {
  const r = updateRig(failed('甲')); t.after(r.done)
  await r.flow.refresh()
  r.be.refuse = SOON
  await r.flow.request('Q')
  r.be.status = { state: 'pending', detail: '' }
  await r.flow.refresh()
  assert.equal(r.button().label, '已送出更新要求')
  r.be.status = failed('甲')
  await r.flow.refresh()
  assert.deepEqual([r.button().label, r.button().title], ['更新失敗，重試', '甲'])
  await r.flow.request('Q')
  r.be.status = null
  await r.flow.refresh()
  assert.deepEqual([r.button().label, r.button().tone], ['更新', 'idle'])
})

test('#8532 畫面上的狀態是舊的：按下去才第一次讀到後台那筆失敗，也不能蓋掉這次的原因；讀不到狀態時照樣留著', async t => {
  const r = updateRig(null); t.after(r.done)
  await r.flow.refresh()
  r.be.status = failed('別的地方按的那次')
  r.be.refuse = SOON
  await r.flow.request('Q')
  assert.equal(r.button().title, SOON)
  r.be.down = true
  await r.flow.request('Q')
  await r.flow.refresh()
  assert.equal(r.button().title, SOON)
  r.be.down = false
  await r.flow.refresh()
  assert.equal(r.button().title, SOON)
  r.be.status = failed('又一次')
  await r.flow.refresh()
  assert.equal(r.button().title, '又一次')
  await r.flow.request('Q')
  assert.equal(r.button().title, SOON, '再按一次，又說這次的')
})

test('#8532 設備詳情：更新失敗按重試，問號裡寫的是這次的原因', async t => {
  const r = updateRig(failed('下載或驗簽失敗')); t.after(r.done)
  const dev = acctDeviceTree({ selfNode: 'P', friends: [{ id: fid('Q', 'a'), node: 'Q', agent: 'a', nick: 'a', status: 'online', kind: 'claude', lastAt: 0 }], nodeOrder: ['P', 'Q'], machines: { Q: { platform: 'windows' } }, reports: {}, asn: { Q: [{ version: '0.4.1', status: 'online' }] } }).find(d => d.key === 'Q')
  const rel = stampReleases(initialReleases(), await loadReleases(async () => RELEASES), Date.now())
  const m = mountComponent({
    components: { AsnDeviceDetail },
    setup() {
      const { ref, shallowRef, reactive } = globalThis.Vue
      return { dev, ...useDeviceUpdate({ cur: shallowRef(dev), onScreen: ref(true), rel: reactive(rel), loadRel: async () => {}, api: updateApi, errorText: plainMessage, timers: { setTimer: () => 1, clearTimer: () => {} } }) }
    },
    template: '<asn-device-detail layout="stack" :dev="dev" :asn-update="devUpdate" @asn-update="pressDevUpdate"></asn-device-detail>',
  })
  t.after(() => m.unmount())
  const help = await waitFor(() => m.find('button[aria-label="失敗原因"]'), { what: '問號' })
  await m.trigger(help, 'click')
  assert.match(m.find('.asn-note').textContent, /下載或驗簽失敗/)
  r.be.refuse = SOON
  await m.trigger(m.findByText('重試', 'button'), 'click')
  await waitFor(() => m.container.innerHTML.includes('請稍候一分鐘再試') || m.find('button[aria-label="失敗原因"]'), { what: '這次的結果' })
  if (!m.container.innerHTML.includes('請稍候一分鐘再試')) await m.trigger(m.find('button[aria-label="失敗原因"]'), 'click')
  assert.match(m.find('.asn-note').textContent, /請稍候一分鐘再試/)
})

const TOKEN = 'a'.repeat(40)
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)) }
function phone({ prefs = { value: { vibrateMsg: true, push: true } }, net = { up: true }, node = 'P1', state = { value: 'unavailable' } } = {}) {
  const did = [], saved = []
  let emit = null, online = null
  const win = {}, timers = []
  bindShellEvents(win, createEventHub())
  const push = createPhonePush({
    node, prefs, state, log: () => {}, save: v => saved.push(JSON.parse(JSON.stringify(v))),
    native: { state: () => 'granted', askPermission() {}, requestToken: () => did.push('request'), deleteToken: () => did.push('delete'), onEvent: fn => { emit = fn; return () => {} } },
    api: { register: async () => { did.push('register') }, unregister: async () => { if (net.slow) await net.slow; if (!net.up) throw new Error('push_unregister_failed'); did.push('unregister') } },
    stateApi: { foreground: async () => {} },
    network: { onOnline: fn => { online = fn; return () => {} } },
    env: { win, doc: { visibilityState: 'visible', addEventListener() {} }, every: (fn, ms) => timers.push([fn, ms]) },
  })
  return { push, did, saved, prefs, net, token: async () => { emit({ t: 'token', token: TOKEN }); await settle() }, online: async () => { net.up = true; online?.(); await settle() }, back: async () => { win.__asnFgEvent(false); win.__asnFgEvent(true); await settle() }, renew: async () => { timers.find(x => x[1] === FG_RENEW_MS)[0](); await settle() }, count: k => did.filter(x => x === k).length }
}

test('#8532 沒網路時關掉通知：連上網就自己補取消，成功之後不再重做', async () => {
  const p = phone({ net: { up: false } })
  p.push.start()
  p.push.setOn(false)
  await settle()
  assert.equal(p.count('unregister'), 0)
  await p.online()
  assert.equal(p.count('unregister'), 1)
  await p.online(); await p.back(); await p.renew()
  assert.equal(p.count('unregister'), 1)
  assert.deepEqual(p.saved.at(-1), { vibrateMsg: true, push: false }, '做成就清掉，其他偏好原樣')
  assert.equal(p.count('register'), 0)
})

test('#8532 沒網路時關掉通知：關掉 App 再打開也會補；回前景、開著等也會補', async () => {
  for (const how of ['start', 'back', 'renew']) {
    const p = phone({ net: { up: false } })
    p.push.start(); p.push.setOn(false); await settle()
    const again = phone({ prefs: { value: p.saved.at(-1) }, net: { up: how === 'start' } })
    again.push.start(); await settle()
    if (how !== 'start') { assert.equal(again.count('unregister'), 0); again.net.up = true; await again[how]() }
    assert.equal(again.count('unregister'), 1, how)
    assert.deepEqual(again.saved.at(-1), { vibrateMsg: true, push: false }, how)
    assert.equal(again.count('request'), 0, '關著就不再要權杖')
  }
})

test('#8532 一按關就先記下來：取消還沒回來 App 就被關掉，重開照樣補', async () => {
  const p = phone({ net: { up: true, slow: new Promise(() => {}) } })
  p.push.start(); p.push.setOn(false); await settle()
  const again = phone({ prefs: { value: p.saved.at(-1) } })
  again.push.start(); await settle()
  assert.equal(again.count('unregister'), 1)
})

test('#8532 沒關成功之後又打開：不補取消，照樣註冊', async () => {
  const p = phone({ net: { up: false } })
  p.push.start(); p.push.setOn(false); await settle()
  p.push.setOn(true); await p.token()
  await p.online(); await p.back()
  assert.equal(p.count('unregister'), 0)
  assert.equal(p.count('register'), 1)
  assert.deepEqual(p.saved.at(-1), { vibrateMsg: true, push: true })
})

test('#8532 關、開、再關：第一次的取消晚回來成功，不能把第二次還沒關成功的記號清掉', async () => {
  let release
  const net = { up: true, slow: new Promise(r => { release = r }) }
  const p = phone({ net })
  p.push.start(); p.push.setOn(false); await settle()
  p.push.setOn(true)
  const first = net.slow
  let fail
  net.slow = new Promise((_, rej) => { fail = rej })
  p.push.setOn(false); await settle()
  release(); await first; await settle()
  fail(new Error('push_unregister_failed')); await settle()
  net.slow = null
  const before = p.count('unregister')
  await p.online()
  assert.equal(p.count('unregister'), before + 1)
})

test('#8532 換了帳號：上一個帳號留下的不替這個帳號取消，只刪手機上的權杖，記號也收掉', async () => {
  const p = phone({ net: { up: false }, node: 'P1' })
  p.push.start(); p.push.setOn(false); await settle()
  const b = phone({ prefs: { value: p.saved.at(-1) }, node: 'P2' })
  b.push.start(); await settle()
  assert.equal(b.count('unregister'), 0)
  assert.ok(b.count('delete') >= 1)
  assert.deepEqual(b.saved.at(-1), { vibrateMsg: true, push: false })
  b.push.setOn(true); await b.token(); await b.online()
  assert.deepEqual([b.count('register'), b.count('unregister')], [1, 0])
})

test('#8532 開著通知時登出、取消沒成功：不留記號，下一個帳號照樣收得到通知；登出之後也不再動作', async () => {
  const p = phone({ net: { up: false } })
  p.push.start()
  await p.push.release()
  assert.deepEqual(p.saved, [])
  await p.online(); await p.back()
  assert.equal(p.count('unregister'), 0)
  const b = phone({ prefs: p.prefs, node: 'P2' })
  b.push.start(); await b.token()
  assert.deepEqual([b.count('register'), b.count('unregister')], [1, 0])
})

test('#8532 沒關成功就登出：登出之後不再補；開關是開著的就算留著記號也不取消', async () => {
  const p = phone({ net: { up: false } })
  p.push.start(); p.push.setOn(false); await settle()
  await p.push.release()
  await p.online(); await p.back(); await p.renew()
  assert.equal(p.count('unregister'), 0)
  const on = phone({ prefs: { value: { push: true, pushLeft: 'P1' } } })
  on.push.start(); await on.online(); await on.renew()
  assert.equal(on.count('unregister'), 0)
})

test('#8532 關掉之後正在補取消，同時又打開：打開之後不刪權杖', async () => {
  const p = phone({ net: { up: false } })
  p.push.start(); p.push.setOn(false); await settle()
  let release
  p.net.slow = new Promise(r => { release = r })
  assert.match(p.push.view().denied, /還沒關成功/)
  await p.online(); await p.online()
  const dels = p.count('delete')
  p.push.setOn(true)
  release(); await settle()
  assert.equal(p.count('delete'), dels)
  assert.equal(p.count('unregister'), 1, '正在補的那次沒回來前不重疊')
  assert.equal(p.prefs.value.push, true)
  p.net.slow = new Promise(() => {})
  p.push.setOn(false); await settle()
  assert.equal(p.push.view().denied, '', '這一次還沒有結果，不拿上一次的來講')
})

test('#8532 沒關成功時設定頁寫出來，補成功就不寫', async () => {
  let p = null
  const m = mountComponent({ components: { AsnNotifyPanel }, setup() {
    const { reactive } = globalThis.Vue
    p = phone({ prefs: reactive({ value: { push: true } }), state: reactive({ value: 'unavailable' }), net: { up: false } })
    return { p: p.push, items: notifyItems({ push: true }) }
  }, template: '<asn-notify-panel :items="items" :push="p.view()" @push="v => p.setOn(v)"></asn-notify-panel>' })
  try {
    p.push.start()
    p.push.setOn(false); await settle(); await m.nextTick()
    assert.match(m.container.innerHTML, /還沒關成功/)
    await p.online(); await m.nextTick()
    assert.doesNotMatch(m.container.innerHTML, /還沒關成功/)
  } finally { m.unmount() }
})

const HOUR = 3600_000
async function usageRig(t, { ageS = 5, local = null } = {}) {
  let shift = 0
  const real = Date.now
  t.mock.method(Date, 'now', () => real() + shift)
  const relay = { members: [{ id: 'M1', name: '工作機', agents: [{ name: 'a', status: 'idle', engine: 'claude', partner_id: PID('M1', 'a'), usage: { compact: 1, total: 100, here: 100, age_s: ageS, device: '工作機' } }] }], list: async () => ({ members: structuredClone(relay.members) }), avatar: async () => ({}) }
  const core = new AsnCore({ transport: relay, store: { load: async () => null, save: async () => {} }, selfNode: local ? 'M1' : 'P', windowName: '我' })
  const keep = createRowKeeper()
  const ticks = []
  t.mock.method(globalThis, 'setInterval', (f, ms) => { ticks.push([f, ms]); return 1 })
  t.mock.method(globalThis, 'clearInterval', () => {})
  let friend = null, view = null
  const pull = async (age = ageS) => { relay.members[0].agents[0].usage.age_s = age; await core.refreshRoster(); friend.value = keep(core.snapshot().friends)[0] }
  const m = mountComponent({ setup() { friend = globalThis.Vue.ref(null); view = usePaneUsage({ props: { get friend() { return friend.value }, selfNode: local ? 'M1' : 'P', get usageApi() { return local ? { usageGet: async () => local(), usageRecalc: async () => ({ total: 100, here: 100, before: 0, age_s: 1 }) } : null } }, isRoom: { value: false }, isNotice: { value: false }, tell() {} }); return {} }, template: '<i></i>' })
  t.after(() => m.unmount())
  await pull()
  return {
    pull, m, friend,
    pass: async ms => { shift += ms; for (const [f, every] of ticks) if (every === USAGE_TICK_MS) f(); await settle(); await m.nextTick() },
    recalc: () => view.usageRecalc(),
    meta: () => view.usageV.value.tokens.meta, stale: () => view.usageV.value.stale?.age ?? '',
  }
}

test('#8532 名單一直更新不到：用量的時間照著變舊，超過半小時照樣標成舊資料', async t => {
  const u = await usageRig(t)
  assert.equal(u.meta(), '工作機・剛剛更新')
  await u.pass(10 * 60_000)
  assert.equal(u.meta(), '工作機・10 分鐘前更新')
  await u.pass(3 * HOUR)
  assert.equal(u.stale(), '3 小時前')
  await u.pull(5); await u.pass(0)
  assert.equal(u.meta(), '工作機・剛剛更新', '名單回來就照新的')
})

test('#8532 名單照常更新、數字沒變：不管過多久都照這次收到的算，列還是沿用同一份', async t => {
  const u = await usageRig(t)
  const first = globalThis.Vue.toRaw(u.friend.value)
  for (let i = 0; i < 60; i++) { await u.pass(60_000); await u.pull(5) }
  await u.pass(0)
  assert.equal(u.meta(), '工作機・剛剛更新')
  assert.equal(globalThis.Vue.toRaw(u.friend.value), first)
})

test('#8532 時鐘往回撥：不寫出怪數字，照名單說的秒數', async t => {
  const u = await usageRig(t, { ageS: 600 })
  await u.pass(-2 * HOUR)
  assert.equal(u.meta(), '工作機・10 分鐘前更新')
  await u.pull(600); await u.pass(5 * 60_000)
  assert.equal(u.meta(), '工作機・15 分鐘前更新')
})

test('#8532 自己這台的夥伴：照本機讀到的那一刻算，名單很久沒更新也不會變舊', async t => {
  const u = await usageRig(t, { local: () => ({ total: 100, here: 100, before: 0, age_s: 3 }) })
  await settle()
  await u.pass(3 * HOUR)
  assert.equal(u.meta(), '工作機・剛剛更新')
})

test('#8532 自己這台一直讀不出新的（卡住沒回）：照上次讀到、上次校準的那一刻往上加', async t => {
  let n = 0
  const u = await usageRig(t, { local: () => (n++ === 0 ? { total: 100, here: 100, before: 0, age_s: 3 } : new Promise(() => {})) })
  await settle()
  await u.pass(10 * 60_000)
  assert.equal(u.meta(), '工作機・10 分鐘前更新')
  await u.recalc(); await u.pass(0)
  assert.equal(u.meta(), '工作機・剛剛更新')
  await u.pass(20 * 60_000)
  assert.equal(u.meta(), '工作機・20 分鐘前更新')
})

test('#8532 清單頁把這支手機的節點交給推播，換帳號才分得出來', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /createPhonePush\(\{ node: info\.node, /)
})
