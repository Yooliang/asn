import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

globalThis.AsnAndroid = {}
const { caps, attrs, isPhone, shellOf } = await import('../../ui/shells/current-shell.mjs')
const { transportsFor } = await import('../../ui/shells/transports.mjs')
const { capsAndroid } = await import('../../ui/shells/caps-android.mjs')
const { capsDesktop } = await import('../../ui/shells/caps-desktop.mjs')
const { ATTRS_ANDROID, ATTRS_DESKTOP } = await import('../../ui/shells/platform-attrs.mjs')
const list = await import('../../ui/pages/list/ops-transport.mjs')
const { windowPortsFor, PHONE_VIEWPORT } = await import('../../ui/shells/window-ports.mjs')
const { windowApi, shellApi, renameCommandOf } = await import('../../ui/lib/core/tauri.mjs')
const { phoneCommands, WINDOW_COMMANDS } = await import('../smoke/probes/phoneShell.mjs')
const hostSeam = await import('../../ui/lib/core/host.mjs')
const { setHost, makeHost } = hostSeam

test('#3186 跑在手機外殼：能力表、版面屬性、清單頁挑到的傳輸都是手機那份', () => {
  assert.equal(isPhone, true)
  assert.equal(caps, capsAndroid)
  assert.equal(attrs, ATTRS_ANDROID)
  const phone = transportsFor(capsAndroid)
  assert.equal(list.launchApi, phone.launch)
  assert.equal(list.opsApi, phone.partnerOps)
  assert.equal(list.modelsApi, phone.models)
  assert.equal(list.siteApi, phone.site)
  assert.equal(list.launchSetupApi, undefined)
})

test('#3186 沒有手機外殼物件（電腦、網頁預覽、測試）：照電腦那份', () => {
  for (const host of [{}, undefined, { AsnAndroid: null }]) {
    assert.deepEqual(shellOf(host), { isPhone: false, isWeb: false, caps: capsDesktop, attrs: ATTRS_DESKTOP, kind: 'desktop' })
  }
})

test('#3186 電腦拿到原本那份視窗指令', () => {
  const desk = windowPortsFor(capsDesktop)
  assert.equal(desk.window, windowApi)
  assert.equal(desk.shell, shellApi)
})

test('#3186 手機的視窗指令與電腦同一組名字，而且不叫後台', async () => {
  const calls = []
  globalThis.__TAURI__ = { core: { invoke: async cmd => { calls.push(cmd) } } }
  const screen = { visibilityState: 'visible' }
  const phone = windowPortsFor(capsAndroid, screen)
  assert.deepEqual(Object.keys(phone.window).sort(), Object.keys(windowApi).sort())
  assert.deepEqual(Object.keys(phone.shell).sort(), Object.keys(shellApi).sort())
  for (const name of Object.keys(windowApi)) await phone.window[name]('a', 'b')
  await phone.shell.showMain()
  assert.deepEqual(calls, [])
  assert.deepEqual(await phone.window.openWindows(), [[], []])
  assert.deepEqual(await phone.window.closeChats(), [])
  assert.deepEqual(await phone.window.closeAllPanels(), [])
  assert.equal(await phone.window.chatVisible('x'), false)
  assert.equal(await phone.window.mainVisible(), true)
  screen.visibilityState = 'hidden'
  assert.equal(await phone.window.mainVisible(), false)
  delete globalThis.__TAURI__
})

test('#3186 手機上沒有本機終端與夥伴提醒：兩支輪詢不啟動', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/ads-terms.mjs', import.meta.url), 'utf8')
  assert.match(src, /if \(!info\.shot && partnerNoticeApi\) createPartnerNoticePoller\(/)
  assert.match(src, /const termPoller = info\.shot \|\| !localTermApi \? null : createTermPoller\(/)
})

test('#3186 清單頁改設備名在手機上走手機指令', () => {
  const phone = phoneCommands()
  assert.ok(phone.includes(renameCommandOf(true)))
  assert.ok(!phone.includes(renameCommandOf(false)))
  assert.match(fs.readFileSync(new URL('../../ui/pages/list/launch-state.mjs', import.meta.url), 'utf8'), /renameDeviceFromPage\(invoke, store\(ONBOARD_STORE\), \{ node, name, phone: isPhone \}\)/)
})

test('#3185 手機外殼沒有 desktopOnly：掛上桌面提問不丟錯，本機兩支指令退成不回東西', async () => {
  assert.equal(list.deskAskApi, undefined)
  const realInterval = globalThis.setInterval
  const realVue = globalThis.Vue
  const timers = []
  globalThis.setInterval = fn => { timers.push(fn); return 0 }
  globalThis.Vue = new Proxy({}, { get: () => o => o })
  const target = { addEventListener() {}, visibilityState: 'visible', querySelector: () => null }
  const realWindow = globalThis.window, realDocument = globalThis.document
  globalThis.window = target
  globalThis.document = target
  try {
    const { useDeskAsk } = await import('../../ui/pages/list/use-desk-ask.mjs')
    const hub = { on() {} }
    const ask = useDeskAsk({ view: { value: 'list' }, ui: { active: '' }, friends: { value: [] }, pendingRows: { value: [] }, selfNode: 'n', signedIn: () => true, say() {}, hub })
    assert.equal(typeof ask.setPane, 'function')
    assert.equal(typeof ask.askBox, 'function')
    for (const fn of timers) await fn()
    const before = timers.length
    useDeskAsk({ view: { value: 'list' }, ui: { active: '' }, friends: { value: [] }, selfNode: 'n', signedIn: () => true, say() {}, hub })
    for (const fn of timers.slice(before)) await fn()
  } finally {
    globalThis.setInterval = realInterval
    globalThis.Vue = realVue
    if (realWindow === undefined) delete globalThis.window; else globalThis.window = realWindow
    if (realDocument === undefined) delete globalThis.document; else globalThis.document = realDocument
  }
})

test('#3186 清單頁的群組讀寫在手機上叫的都是手機有的指令', async () => {
  const calls = []
  const before = hostSeam.host
  setHost(makeHost({ core: { invoke: async cmd => { calls.push(cmd) } } }))
  const { rooms } = transportsFor(capsAndroid)
  await rooms.rooms()
  await rooms.read({})
  await rooms.post({})
  await rooms.attach({})
  setHost(before)
  assert.deepEqual(calls, ['relay_rooms', 'android_room_read', 'android_room_post', 'relay_send_attachment'])
  const phone = phoneCommands()
  assert.deepEqual(calls.filter(c => !phone.includes(c)), [])
  const src = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /rooms: roomsApi \} = transportsFor\(caps\)/)
  assert.match(src, /createRoomHub\(\{[^}]*\broomApi: roomsApi\b/)
})

test('#3186 手機版指令清單裡沒有視窗指令（所以清單頁不能叫）', () => {
  const phone = phoneCommands()
  assert.ok(phone.includes('startup_info') && phone.includes('relay_list'), '清單沒抓到')
  assert.deepEqual(WINDOW_COMMANDS.filter(c => phone.includes(c)), [])
  assert.match(PHONE_VIEWPORT, /viewport-fit=cover/)
})
