import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { usePaneTerm } = await import('../../ui/lib/chat/chatpane/pane-term.mjs')
const { RemoteView } = await import('../../ui/lib/term/term-remote.mjs')
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { makeMobileRemoteInputApi, makeMobileRemoteViewApi, CANCELLED } = await import('../../ui/lib/mobile/mobile-remote-view.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const TOKEN = 'a'.repeat(64)
const tick = () => new Promise(r => setTimeout(r, 0))

function phone({ answer = 'ok' } = {}) {
  let grant = false
  const calls = [], asks = []
  const invoke = async (cmd, args) => {
    calls.push([cmd, args])
    if (cmd === 'android_known_list') return { peers: ['H', 'J'].map(node => ({ node, name: node, confirmed: true })) }
    if (cmd === 'android_known_token') return TOKEN
    if (cmd === 'term_view_remote_available') return true
    if (cmd === 'term_view_remote_granted') return grant
    if (!grant && args.challenge !== TOKEN) throw new Error('沒有完成本人驗證')
    grant = true
    return { id: 'v1', expires_s: Math.floor(Date.now() / 1000) + 600 }
  }
  const confirm = async challenge => { asks.push(challenge); return answer }
  const view = makeMobileRemoteViewApi({ confirm, invoke }), input = makeMobileRemoteInputApi({ confirm, invoke })
  const starts = () => calls.filter(c => c[0] === 'term_view_remote_start')
  return { calls, asks, view, input, starts, expire: () => { grant = false } }
}

test('手機驗過一次：之後看和打字都不再驗，換夥伴、換電腦也不用', async () => {
  const p = phone()
  await p.view.start('H', '甲')
  assert.equal(p.asks.length, 1)
  await p.input.start('H', '甲')
  await p.view.start('H', '甲')
  assert.equal(p.asks.length, 1)
  assert.deepEqual(p.starts().map(c => c[1].challenge), [TOKEN, undefined, undefined])
  assert.deepEqual(p.calls.filter(c => c[0] === 'android_known_token').map(c => c[1]), [{ action: 'screen', node: 'H' }])
  await p.input.start('H', '乙')
  await p.view.start('J', '甲')
  await p.input.start('J', '甲')
  assert.equal(p.asks.length, 1)
  assert.ok(p.calls.filter(c => c[0] === 'term_view_remote_granted').every(c => c[1] === undefined), '問的是整支手機，不分哪一台')
})

test('#3290 逾時之後打字要重驗，重驗一次後看也通', async () => {
  const p = phone()
  await p.view.start('H', '甲')
  p.expire()
  await p.input.start('H', '甲')
  assert.equal(p.asks.length, 2)
  await p.view.start('H', '甲')
  assert.equal(p.asks.length, 2)
})

test('#3290 沒驗過不能看也不能打：取消、沒設螢幕鎖都不發起', async () => {
  for (const [answer, code] of [['cancel', CANCELLED], ['no_lock', 'no_lock']]) {
    const p = phone({ answer })
    await assert.rejects(p.view.start('H', '甲'), e => e.code === code)
    await assert.rejects(p.input.start('H', '甲'), e => e.code === code)
    assert.deepEqual(p.starts(), [])
  }
})

async function pane(p) {
  const said = [], out = {}
  let props
  const Host = {
    setup() {
      Object.assign(out, usePaneTerm({ props, emit: () => {}, bar: { hold() {}, release() {}, withdraw() {} }, say: m => said.push(m) }))
      return () => globalThis.Vue.h('i')
    },
  }
  const m = mountComponent(Host, V => {
    props = V.reactive({ friend: { id: 'H/p1', node: 'H', nick: '甲', agent: '甲', engine: 'claude', status: 'idle' }, selfNode: 'S', noBar: true, viewActive: true, active: false, remoteViewApi: p.view, remoteInputApi: p.input, termViewApi: null, beingViewed: [] })
    return {}
  })
  const settle = async () => { for (let i = 0; i < 5; i++) { await tick(); await m.nextTick() } }
  await settle()
  const enter = async () => {
    out.showTerm(); await settle()
    assert.ok(out.remoteShown.value)
    await p.view.start('H', '甲')
  }
  const visibility = async state => {
    Object.defineProperty(m.document, 'visibilityState', { value: state, configurable: true })
    m.document.dispatchEvent(new m.window.Event('visibilitychange'))
    await settle()
  }
  const close = () => { delete m.document.visibilityState; m.unmount() }
  return { m, out, props, said, settle, enter, visibility, close }
}

const typingAsksAgain = async p => {
  const before = p.asks.length
  await p.input.start('H', '甲')
  return p.asks.length - before
}

test('手機離開畫面、切夥伴、離開對話分頁、切到別的 App、關掉對話：都不作廢，回來打字不用重驗', async () => {
  const leave = {
    切回對話: v => v.out.showMsgs(),
    離開對話分頁: v => { v.props.viewActive = false },
    切夥伴: v => { v.props.friend = { ...v.props.friend, id: 'J/p2', node: 'J' } },
    進背景: v => v.visibility('hidden'),
    關掉對話: v => v.m.unmount(),
  }
  for (const [name, go] of Object.entries(leave)) {
    const p = phone(), v = await pane(p)
    await v.enter()
    const before = p.calls.length
    await go(v)
    await v.settle()
    assert.deepEqual(p.calls.slice(before).map(c => c[0]).filter(c => c !== 'term_view_remote_available'), [], `${name}：不動驗過的紀錄`)
    assert.equal(await typingAsksAgain(p), 0, name)
    v.close()
  }
})

test('#3290 還在畫面上：切到打字、回到前景，不用再驗', async () => {
  const p = phone(), v = await pane(p)
  await v.enter()
  v.out.remoteTyping.value = true
  await v.settle()
  assert.ok(v.out.typingShown.value)
  await v.visibility('visible')
  assert.equal(await typingAsksAgain(p), 0)
  v.close()
})

test('#3290 本人取消驗證：回到訊息、終端區收掉、沒有發起、沒有多出提示，只留一行紀錄', async () => {
  const p = phone({ answer: 'cancel' }), logged = [], info = console.info
  console.info = (...a) => { logged.push(a.join(' ')) }
  const friend = { id: 'H/p1', node: 'H', nick: '甲', agent: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }
  const m = mountComponent(ChatPane, V => V.reactive({ friend, log: [], selfNode: 'S', noBar: true, phone: true, viewActive: true, active: false, remoteViewApi: p.view, remoteInputApi: p.input, eventHub: rigHub().hub }), { globals: { Terminal: class {} } })
  const settle = async () => { for (let i = 0; i < 20; i++) { await tick(); await m.nextTick() } }
  try {
    await settle()
    const before = m.find('.chatpane-body').innerHTML
    await m.trigger(m.find('.m-term-switch'), 'click')
    await settle()
    assert.equal(p.asks.length, 1)
    assert.deepEqual(p.starts(), [])
    assertNoEl(m, '.term-remote')
    assert.equal(m.find('.m-term-switch').getAttribute('aria-label'), '終端')
    assert.equal(m.find('.chatpane-body').innerHTML, before)
    assert.ok(!m.container.textContent.includes('沒有完成本人驗證'))
    assert.deepEqual(logged.filter(l => l.includes('本人驗證')), ['[ASN] 看別台畫面沒有完成本人驗證'])
  } finally {
    console.info = info
    m.unmount()
  }
})

test('#3290 看的連線進背景只暫停、回來只繼續，不重新發起', async () => {
  const calls = []
  const api = { start: async () => { calls.push('start'); return { id: 'v1', expires_s: Math.floor(Date.now() / 1000) + 600 } }, stop: async () => {}, pause: async (id, paused) => { calls.push(paused ? 'pause' : 'resume') } }
  const Terminal = class { attachCustomWheelEventHandler() {} attachCustomKeyEventHandler() {} onSelectionChange() { return { dispose() {} } } hasSelection() { return false } open() {} write() {} dispose() {} }
  const m = mountComponent(RemoteView, { api, eventHub: rigHub().hub, node: 'H', name: '甲', barInline: false }, { globals: { Terminal } })
  for (let i = 0; i < 20; i++) { await tick(); await m.nextTick() }
  for (const state of ['hidden', 'visible']) {
    Object.defineProperty(m.document, 'visibilityState', { value: state, configurable: true })
    m.document.dispatchEvent(new m.window.Event('visibilitychange'))
  }
  await tick()
  assert.deepEqual(calls, ['start', 'pause', 'resume'])
  delete m.document.visibilityState
  m.unmount()
})

test('超過次數或時間：開著的終端停下來講原因，按「再看一次」就跳驗證', async () => {
  const p = phone(), rig = rigHub()
  const Terminal = class { attachCustomWheelEventHandler() {} attachCustomKeyEventHandler() {} onSelectionChange() { return { dispose() {} } } hasSelection() { return false } open() {} write() {} dispose() {} }
  const api = { ...p.view, stop: async () => {}, pause: async () => {} }
  const m = mountComponent(RemoteView, { api, eventHub: rig.hub, node: 'H', name: '甲' }, { globals: { Terminal } })
  const settle = async () => { for (let i = 0; i < 20; i++) { await tick(); await m.nextTick() } }
  await settle()
  assert.equal(p.asks.length, 1)
  p.expire()
  const text = JSON.parse(fs.readFileSync(new URL('../../../shared/i18n/zh-Hant.json', import.meta.url), 'utf8'))['view_end.verify_again']
  rig.fire('term-view-remote-end', { id: 'v1', text })
  await settle()
  assert.ok(m.container.textContent.includes(text))
  await m.trigger(m.find('.term-view-lost button'), 'click')
  await settle()
  assert.equal(p.asks.length, 2)
  assert.equal(p.starts().length, 2)
  m.unmount()
})

test('手機的畫面沒有自己作廢或延長驗證的指令：什麼時候要重驗只由手機端算', () => {
  const src = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  for (const f of ['src-tauri/src/lib.rs', 'src-tauri/src/android/android.rs', 'ui/lib/core/tauri.mjs', 'ui/lib/mobile/mobile-remote-view.mjs']) assert.doesNotMatch(src(f), /term_view_remote_revoke|useScreenGrant/, f)
  const main = src('src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/MainActivity.kt')
  assert.match(main.split('override fun onCreate(')[1].split('\n  }')[0], /LockCount\.watch\(this\)/)
  const count = src('src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/LockCount.kt')
  assert.match(count, /override fun onReceive\(c: Context, i: Intent\) = counter\.locked\(\)\n\s+\}, IntentFilter\(Intent\.ACTION_SCREEN_OFF\)\)/)
  assert.match(count, /File\(app\.filesDir, "\.irori-asn\/consent"\)/)
  assert.doesNotMatch(src('src-tauri/gen/android/app/src/main/java/tw/yooliang/asn/AsnBridge.kt'), /LockCount/)
  const rust = src('src-tauri/src/device/consent.rs')
  assert.match(rust, /LOCKS_FILE: &str = "locks"/)
  const android = src('src-tauri/src/android/android.rs')
  const start = android.split('pub async fn term_view_remote_start(')[1].split('\n}\n')[0]
  assert.match(start, /if kept\.is_ok\(\) \{\n\s*crate::rt::spawn\(crate::consent::end_when_over\(app\.data_dir\.clone\(\), views\.inner\(\)\.clone\(\), begun\.id\.clone\(\)\)\);/)
  assert.match(android.split('pub fn term_view_remote_set(')[1].split('\n}\n')[0], /crate::consent::set_paused\(&app\.data_dir, views\.inner\(\), &id, paused\);/)
})
