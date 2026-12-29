import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { bindShellEvents } from '../../ui/lib/mobile/shell-events.mjs'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'

const calls = []
const backend = { logoutFails: false }
globalThis.__TAURI__ = {
  core: {
    invoke: async (cmd, args) => {
      calls.push(cmd)
      if (cmd === 'auth_status') return { signed_in: true }
      if (cmd === 'auth_logout' && backend.logoutFails) throw new Error('連線逾時')
      return null
    },
  },
}
const { startForegroundReport, FG_RENEW_MS } = await import('../../ui/lib/mobile/foreground-report.mjs')
const { createPhonePush } = await import('../../ui/pages/list/phone-push.mjs')
const { PUSH_SYNC_MIN_MS } = await import('../../ui/lib/mobile/mobile-push.mjs')
const { LogoutPanel } = await import('../../ui/lib/account/login-panel.mjs')

const TOKEN = 'a'.repeat(40)
const network = { onOnline: () => () => {} }
const fakeEnv = () => {
  const listeners = [], timers = []
  const doc = { visibilityState: 'visible', addEventListener: (name, fn) => listeners.push([name, fn]) }
  const win = {}
  bindShellEvents(win, createEventHub())
  return { win, doc, every: (fn, ms) => timers.push([fn, ms]), listeners, timers }
}
const fakeNative = () => {
  const did = []
  let emit = null
  return {
    did,
    emit: e => emit(e),
    state: () => 'granted',
    askPermission: () => did.push('ask'),
    requestToken: () => did.push('request'),
    deleteToken: () => did.push('delete'),
    onEvent: fn => { emit = fn; return () => {} },
  }
}
const build = (prefs = { value: undefined }) => {
  const did = [], native = fakeNative(), env = fakeEnv()
  const push = createPhonePush({
    native, prefs, state: { value: 'unavailable' }, env, log: () => {},
    save: mobilePrefs => did.push(['save', mobilePrefs]),
    api: { register: async t => did.push(['register', t]), unregister: async () => did.push(['unregister']) },
    stateApi: { foreground: async fg => did.push(['foreground', fg]) }, network,
  })
  return { push, native, env, did, prefs }
}
const settle = () => new Promise(resolve => setImmediate(resolve))
const confirmLogout = async (m) => {
  const btn = await waitFor(() => m.findAll('.logout-set button').find(b => b.textContent.trim() === '登出'), { what: '登出鈕出現' })
  await m.trigger(btn, 'click')
  await m.trigger(m.findByText('登出', 'button', m.find('.asn-confirm')), 'click')
}

test('#3186 前景回報：外殼事件、看得到與否、啟動、前景續命都走同一支；背景不續命', () => {
  const env = fakeEnv(), told = []
  startForegroundReport(fg => told.push(fg), env)
  assert.deepEqual(told, [true], '啟動時先告知一次')
  assert.equal(typeof env.win.__asnFgEvent, 'function', '外殼 onStart／onStop 叫得到')
  env.doc.visibilityState = 'hidden'
  env.listeners.find(([n]) => n === 'visibilitychange')[1]()
  assert.deepEqual(told, [true, false])
  const [renew, ms] = env.timers[0]
  assert.equal(ms, FG_RENEW_MS)
  renew()
  assert.deepEqual(told, [true, false], '背景不續命')
  env.doc.visibilityState = 'visible'
  env.listeners.find(([n]) => n === 'visibilitychange')[1]()
  renew()
  assert.deepEqual(told, [true, false, true, true], '回到前景立刻告知，之後續命')
})

test('#3186 前景回報：同一個頁面只綁一次，第二次呼叫不再掛監聽與續命', () => {
  const env = fakeEnv(), first = [], second = []
  startForegroundReport(fg => first.push(fg), env)
  startForegroundReport(fg => second.push(fg), env)
  assert.equal(env.listeners.length, 1)
  assert.equal(env.timers.length, 1)
  env.win.__asnFgEvent(false)
  assert.deepEqual([first, second], [[true, false], []])
})

test('#3186 前景回報：外殼說進背景之後，就算網頁還以為看得到，續命也不報前景', () => {
  const env = fakeEnv(), told = []
  startForegroundReport(fg => told.push(fg), env)
  const [renew] = env.timers[0]
  env.win.__asnFgEvent(false)
  renew()
  assert.deepEqual(told, [true, false])
  env.win.__asnFgEvent(true)
  renew()
  assert.deepEqual(told, [true, false, true, true])
})

test('#3186 清單頁的推播：開始後取權杖並註冊；之前不向系統要', async () => {
  const { push, native, did } = build()
  assert.deepEqual(native.did, [], '核心還沒起來不取權杖')
  push.start()
  assert.deepEqual(native.did, ['request'])
  native.emit({ t: 'token', token: TOKEN })
  await settle()
  assert.ok(did.some(d => d[0] === 'register' && d[1] === TOKEN))
  assert.deepEqual(push.view().show && push.view().checked, true)
})

test('#8823 推播註冊好沒有：後台收下權杖才算；沒權限、關掉、登出、註冊失敗都不算', async () => {
  const { push, native, prefs } = build()
  push.start()
  assert.equal(push.pushed(), false, '還沒收下權杖')
  native.emit({ t: 'token', token: TOKEN })
  await settle()
  assert.equal(push.pushed(), true)
  for (const [what, e] of [['系統換了權杖', { t: 'refresh' }], ['取不到權杖', { t: 'token-error' }], ['權杖格式不對', { t: 'token', token: 'x' }]]) {
    native.emit(e)
    await settle()
    assert.equal(push.pushed(), false, what)
    native.emit({ t: 'token', token: TOKEN })
    await settle()
    assert.equal(push.pushed(), true, `${what}，重新註冊好了`)
  }
  native.state = () => 'denied'
  assert.equal(push.pushed(), false, '通知權限被收回')
  native.state = () => 'granted'
  prefs.value = { push: false }
  assert.equal(push.pushed(), false, '使用者關掉')
  prefs.value = { push: true }
  await push.release()
  assert.equal(push.pushed(), false, '登出')
  let down = false
  const bad = createPhonePush({
    native, prefs: { value: undefined }, state: { value: 'unavailable' }, env: fakeEnv(), log: () => {}, save: () => {},
    api: { register: async () => { if (down) throw new Error('HTTP 500') }, unregister: async () => {} }, stateApi: { foreground: async () => {} }, network,
  })
  bad.start()
  native.emit({ t: 'token', token: TOKEN })
  await settle()
  assert.equal(bad.pushed(), true)
  down = true
  native.emit({ t: 'token', token: TOKEN })
  await settle()
  assert.equal(bad.pushed(), false, '之前註冊好了，後來再註冊失敗')
  assert.equal(createPhonePush({ native: null, prefs: { value: undefined }, state: {}, env: fakeEnv(), log: () => {}, save: () => {}, stateApi: { foreground: async () => {} }, network }).pushed(), false, '沒有推播服務')
})

test('#3186 清單頁的推播：一直在前景的續命不重新要權杖，從背景回來才同步', t => {
  let clock = 1_000_000
  t.mock.method(Date, 'now', () => clock)
  const { push, native, env } = build()
  push.start()
  const asked = () => native.did.filter(d => d === 'request').length
  const [renew] = env.timers[0]
  for (let i = 0; i < 4; i++) { clock += PUSH_SYNC_MIN_MS; renew() }
  assert.equal(asked(), 1, '每次要權杖都會向後台註冊一次')
  env.win.__asnFgEvent(false)
  clock += PUSH_SYNC_MIN_MS
  env.win.__asnFgEvent(true)
  assert.equal(asked(), 2)
})

test('#3186 清單頁關掉推播：取消註冊、刪權杖、記住關閉，其他手機偏好原樣留著', async () => {
  const { push, native, did, prefs } = build({ value: { vibrateMsg: true, push: true } })
  push.start()
  push.setOn(false)
  await settle()
  assert.deepEqual(prefs.value, { vibrateMsg: true, push: false })
  assert.deepEqual(did.find(d => d[0] === 'save')?.[1], { vibrateMsg: true, push: false }, '存進 mobilePrefs，舊手機頁讀得到')
  assert.ok(did.some(d => d[0] === 'unregister'))
  assert.ok(native.did.includes('delete'))
  assert.equal(push.view().checked, false)
})

test('#3186 之前在舊手機頁關掉推播的人，清單頁不重新註冊', () => {
  const { push, native } = build({ value: { push: false } })
  push.start()
  assert.deepEqual(native.did, [])
})

test('#3186 登出：先解除推播登記，再送登出；解除登記失敗也照樣登出', async () => {
  calls.length = 0
  const order = []
  const native = fakeNative()
  const push = createPhonePush({
    native, prefs: { value: undefined }, state: { value: 'unavailable' }, env: fakeEnv(), log: () => {},
    api: { register: async () => {}, unregister: async () => { order.push(`unregister（auth_logout ${calls.includes('auth_logout') ? '已送' : '未送'}）`); throw new Error('offline') } },
    stateApi: { foreground: async () => {} }, network,
  })
  globalThis.location = { reload: () => order.push('reload') }
  const m = mountComponent(LogoutPanel, { autostart: false, beforeLogout: push.release })
  try {
    await confirmLogout(m)
    await waitFor(() => order.includes('reload'), { what: '登出後重載' })
    assert.deepEqual(order, ['unregister（auth_logout 未送）', 'reload'])
    assert.ok(calls.includes('auth_logout'))
    assert.ok(native.did.includes('delete'), '後台沒取消成功也刪掉手機上的權杖')
  } finally { m.unmount() }
})

test('#3186 登出沒成功：推播馬上重新登記，不用重開 App', async () => {
  const { push, native, did } = build()
  push.start()
  const asked = () => native.did.filter(d => d === 'request').length
  const before = asked()
  backend.logoutFails = true
  const m = mountComponent(LogoutPanel, { autostart: false, beforeLogout: push.release })
  try {
    await confirmLogout(m)
    await waitFor(() => asked() > before, { what: '登出失敗後重新取權杖' })
    native.emit({ t: 'token', token: TOKEN })
    await settle()
    assert.ok(did.some(d => d[0] === 'register' && d[1] === TOKEN))
    assert.ok(did.some(d => d[0] === 'unregister'), '登出前有先解除')
  } finally { backend.logoutFails = false; m.unmount() }
})

test('#3186 前景回報：第二次綁定記一行', () => {
  const env = fakeEnv(), logged = []
  startForegroundReport(() => {}, env)
  startForegroundReport(() => {}, { ...env, log: line => logged.push(line) })
  assert.equal(logged.length, 1)
})

test('#3186 兩個登出入口都帶著解除登記；舊手機頁和清單頁共用前景回報', () => {
  const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  assert.match(read('lib/roster/narrow-profile.mjs'), /<logout-panel [^>]*:before-logout="st\.releasePush"/)
  assert.match(read('pages/list/list.js'), /releasePush: phonePush\?\.release/)
  assert.match(read('pages/list/phone-push.mjs'), /startForegroundReport\(tell, env\)/)
  assert.doesNotMatch(read('pages/list/phone-push.mjs'), /__asnFgEvent =|FG_RENEW_MS =/, '清單頁不留自己那一份')
})
