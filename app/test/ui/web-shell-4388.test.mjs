import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { notifyPlan } from '../../ui/lib/notice/notify-plan.mjs'
import { notifyFromSaved } from '../../ui/lib/settings/prefs.mjs'
import { shellOf } from '../../ui/shells/current-shell.mjs'
import { ATTRS_ANDROID, ATTRS_DESKTOP, webAttrs, keepWebAttrs } from '../../ui/shells/platform-attrs.mjs'
import { DEFAULT_IMPLS, TRANSPORT_METHODS, missingMethods, transportKindOf, transportsFor } from '../../ui/shells/transports.mjs'
import { windowPortsFor } from '../../ui/shells/window-ports.mjs'
import { WEB_SUPPORTED_COMMANDS, WEB_UNSUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'
import { WEB_STORE_KEY, WEB_UNSUPPORTED_CODE, WEB_UNSUPPORTED_TEXT, createWebHost } from '../../ui/lib/web/web-host.mjs'
import { WEB_BOOT_SRC, insertWebBoot } from '../../ui/lib/web/web-boot-tag.mjs'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { invoke } from '../../ui/lib/core/tauri.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'

const UI = fileURLToPath(new URL('../../ui', import.meta.url))
const read = rel => fs.readFileSync(path.join(UI, rel), 'utf8').replace(/\r\n/g, '\n')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'vendor' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]))

const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) }, raw: m } }
const unsupported = fn => assert.rejects(fn, e => e.message.includes(WEB_UNSUPPORTED_TEXT) && e.message.includes(WEB_UNSUPPORTED_CODE))
const cleanUnsupported = fn => assert.rejects(fn, e => e.code === WEB_UNSUPPORTED_CODE && e.message === WEB_UNSUPPORTED_TEXT)

test('#4388 網頁能力表：只有提示音與瀏覽器通知是 true，其餘照單上的表全是 false；選到網頁那一組傳輸', () => {
  assert.deepEqual(Object.entries(capsWeb).filter(([, v]) => v).map(([k]) => k), ['notifySound', 'browserNotify'])
  for (const k of ['readAloud', 'tray', 'desktopWindow', 'autostart', 'guard', 'bridge', 'hostAgents', 'claudeLocalLogs', 'shellSelfUpdate', 'quotaReader', 'taskManager', 'biometric', 'vibrate', 'desktopToast', 'push', 'localSpeech', 'qrShow']) {
    assert.equal(capsWeb[k], false, k)
  }
  assert.equal(transportKindOf(capsWeb), 'web')
  assert.deepEqual(Object.keys(capsWeb), Object.keys(capsDesktop))
  assert.deepEqual(Object.keys(capsWeb), Object.keys(capsAndroid))
  assert.deepEqual(Object.keys(capsDesktop).slice(-2), ['notifySound', 'browserNotify'])
})

test('#4388 提示音拆成獨立能力：電腦與手機的來信提示行為不變，網頁有聲音沒系統通知，缺這個能力就整則不提醒', () => {
  const n = { kind: 'msg', sound: 'msg', toast: true, friend: { id: 'A', nick: '甲' }, line: 'x' }
  const prefs = notifyFromSaved({})
  const at = caps => { const { sound, toast, banner } = notifyPlan(n, { caps, notifyPrefs: prefs }); return [sound, toast, banner?.id ?? null] }
  assert.deepEqual(at(capsDesktop), ['msg', true, null])
  assert.deepEqual(at(capsAndroid), [null, false, 'A'])
  assert.deepEqual(at(capsWeb), ['msg', false, 'A'])
  assert.deepEqual(at({ ...capsDesktop, notifySound: false }), [null, true, null])
  const logs = []
  assert.deepEqual(at({ desktopToast: true, vibrate: false }).slice(0, 2), [null, false])
  const quiet = notifyPlan(n, { caps: { desktopToast: true, vibrate: false }, notifyPrefs: prefs, log: m => logs.push(m) })
  assert.deepEqual([quiet.sound, quiet.toast, quiet.banner], [null, false, null])
  assert.equal(logs.length, 1)
})

test('#4388 三種殼：有網頁主機注入才是網頁；手機外殼優先；沒有就是電腦', () => {
  const web = shellOf({}, { kind: 'web' })
  assert.equal(web.isWeb, true)
  assert.equal(web.isPhone, false)
  assert.equal(web.caps, capsWeb)
  assert.equal(web.kind, 'web')
  const both = shellOf({ AsnAndroid: {} }, { kind: 'web' })
  assert.deepEqual([both.kind, both.isPhone, both.isWeb, both.caps], ['phone', true, false, capsAndroid])
  assert.equal(shellOf({ AsnAndroid: {} }).attrs, ATTRS_ANDROID)
  for (const injected of [null, undefined, {}, { kind: 'tauri' }]) {
    const s = shellOf({}, injected)
    assert.deepEqual([s.kind, s.isWeb, s.caps, s.attrs], ['desktop', false, capsDesktop, ATTRS_DESKTOP])
  }
})

test('#4388 網頁的平台屬性：觸控裝置是 touch、窄視窗堆疊成單欄，寬視窗雙欄，視窗變了跟著變', () => {
  const win = (coarse, width) => ({ innerWidth: width, matchMedia: q => ({ matches: q === '(pointer: coarse)' && coarse }) })
  assert.deepEqual({ ...webAttrs(win(false, 1200)) }, { input: 'pointer', layout: 'split' })
  assert.deepEqual({ ...webAttrs(win(true, 1200)) }, { input: 'touch', layout: 'split' })
  assert.deepEqual({ ...webAttrs(win(false, 779)) }, { input: 'pointer', layout: 'stack' })
  assert.deepEqual({ ...webAttrs(win(false, 780)) }, { input: 'pointer', layout: 'split' })
  assert.deepEqual({ ...webAttrs({}) }, { input: 'pointer', layout: 'split' })
  const set = {}
  const root = { setAttribute: (k, v) => { set[k] = v } }
  const listeners = {}
  const w = { innerWidth: 1000, matchMedia: () => ({ matches: false, addEventListener: () => {} }), addEventListener: (e, fn) => { listeners[e] = fn } }
  keepWebAttrs(root, w)
  assert.deepEqual(set, { 'data-input': 'pointer', 'data-layout': 'split' })
  w.innerWidth = 400
  listeners.resize()
  assert.equal(set['data-layout'], 'stack')
})

test('#4388 網頁的視窗接口：沒有視窗與系統匣，不叫後台，初始化只切原生外框、不動手機的 viewport', async () => {
  const calls = []
  const orig = host
  setHost({ available: true, hasEvent: false, window: null, invoke: async cmd => { calls.push(cmd) } })
  const toggled = []
  const doc = globalThis.document
  globalThis.document = { documentElement: { classList: { toggle: (c, on) => toggled.push([c, on]) } } }
  let meta = null
  const screen = { visibilityState: 'visible', querySelector: () => ({ setAttribute: (k, v) => { meta = [k, v] } }) }
  try {
    const ports = windowPortsFor(capsWeb, screen)
    for (const name of Object.keys(ports.window)) await ports.window[name]('a', 'b')
    await ports.shell.showMain()
    await ports.initFrame()
    assert.deepEqual(calls, [])
    assert.deepEqual(toggled, [['frame-native', true]])
    assert.equal(meta, null)
    assert.equal(await ports.window.mainVisible(), true)
    await windowPortsFor(capsAndroid, screen).initFrame()
    assert.ok(meta?.[1].includes('width=device-width'))
  } finally { setHost(orig); globalThis.document = doc }
})

test('#4388 網頁傳輸：收信那組是真的、其餘組丟固定的「不支援」，方法名單齊全，沒有電腦專屬那一包', async () => {
  assert.deepEqual(missingMethods(DEFAULT_IMPLS.web), [])
  const t = transportsFor(capsWeb)
  assert.equal(t.kind, 'web')
  assert.equal(t.desktopOnly, null)
  assert.equal(t.relay, DEFAULT_IMPLS.phone.relay)
  for (const group of Object.keys(TRANSPORT_METHODS).filter(g => g !== 'relay')) {
    for (const name of TRANSPORT_METHODS[group]) await cleanUnsupported(() => t[group][name]('x', 'y', 'z'))
  }
  const orig = host
  const calls = []
  setHost({ ...createWebHost({ storage: memory() }), invoke: async cmd => { calls.push(cmd); return [] } })
  try { await t.relay.list(); await t.relay.inbox() } finally { setHost(orig) }
  assert.deepEqual(calls, ['relay_list', 'relay_inbox'])
})

test('#4388 網頁主機：存檔存在瀏覽器本機（整份讀寫與只改變動欄位，null 刪欄），開連結開新分頁，事件只在同一分頁', async () => {
  const storage = memory()
  const opened = []
  const h = createWebHost({ storage, openTab: url => opened.push(url) })
  assert.deepEqual([h.kind, h.available, h.hasEvent, h.window], ['web', true, true, null])
  assert.equal(await h.invoke('store_load', { name: 'asn-me' }), null)
  await h.invoke('store_save', { name: 'asn-me', text: '{"a":1,"b":2}' })
  assert.equal(await h.invoke('store_load', { name: 'asn-me' }), '{"a":1,"b":2}')
  await h.invoke('settings_patch', { name: 'asn-me', patch: { b: null, c: { d: 3 } } })
  assert.deepEqual(JSON.parse(await h.invoke('store_load', { name: 'asn-me' })), { a: 1, c: { d: 3 } })
  await h.invoke('settings_patch', { name: 'other', patch: { x: 1 } })
  assert.deepEqual(JSON.parse(await h.invoke('store_load', { name: 'other' })), { x: 1 })
  assert.deepEqual(Object.keys(JSON.parse(storage.raw.get(WEB_STORE_KEY))).sort(), ['asn-me', 'other'])
  await h.invoke('open_link', { url: 'https://example.com/a' })
  assert.deepEqual(opened, ['https://example.com/a'])
  const got = []
  const off = await h.listen('asn:x', p => got.push(p))
  await h.emit('asn:x', 1)
  await h.emitTo('main', 'asn:x', 2)
  off()
  await h.emit('asn:x', 3)
  assert.deepEqual(got, [1, 2])
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '不是網址', '', undefined]) {
    await assert.rejects(() => h.invoke('open_link', { url: bad }), /這個網址不能開/)
  }
  assert.deepEqual(opened, ['https://example.com/a'])
  assert.equal(await h.invoke('store_load', { name: 'constructor' }), null)
  assert.equal(await h.invoke('store_load', { name: '__proto__' }), null)
  await unsupported(() => h.invoke('relay_list'))
  await unsupported(() => h.invoke('不存在的指令'))
})

test('#4388 網頁主機：存檔壞掉不丟例外、存不進去講白話；不支援的錯誤經出口留代號', async () => {
  const bad = memory()
  bad.setItem(WEB_STORE_KEY, '{壞掉')
  assert.equal(await createWebHost({ storage: bad }).invoke('store_load', { name: 'n' }), null)
  const full = { getItem: () => null, setItem: () => { throw new Error('quota') } }
  await assert.rejects(() => createWebHost({ storage: full }).invoke('store_save', { name: 'n', text: 'x' }), /瀏覽器存不進設定/)
  const orig = host
  setHost(createWebHost({ storage: memory() }))
  try { await assert.rejects(() => invoke('relay_list'), e => e.code === WEB_UNSUPPORTED_CODE && e.message === WEB_UNSUPPORTED_TEXT) } finally { setHost(orig) }
  assert.ok(LOCAL_KEYS.includes(WEB_STORE_KEY))
})

const scanned = () => {
  const names = new Set()
  for (const f of walk(UI).filter(f => /\.(m?js|html)$/.test(f))) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\b(?:invoke|call)\(\s*['"`]([A-Za-z0-9_]+)['"`]/g)) names.add(m[1])
  }
  for (const n of ['grok_account_switch', 'claude_account_switch']) names.add(n)
  return names
}

test('#4388 殼指令兩份名單：畫面上叫得到的每個指令不是「有對應」就是「回不支援」，兩份不重疊、沒有多餘的名字', () => {
  const both = [...WEB_SUPPORTED_COMMANDS, ...WEB_UNSUPPORTED_COMMANDS]
  assert.equal(new Set(both).size, both.length, '同一個名字不能在兩份名單各出現一次')
  const names = scanned()
  assert.deepEqual([...names].filter(n => !both.includes(n)).sort(), [], '這些指令沒歸進網頁指令表的兩份名單')
  assert.deepEqual(both.filter(n => !names.has(n)), [], '名單裡有畫面上已經不叫的指令，請拿掉')
  assert.equal(names.size, 294)
})

test('#4388 網頁指令表不放電腦專屬指令：電腦專屬傳輸組、視窗與系統匣指令一律在「回不支援」', () => {
  const tauri = read('lib/core/tauri.mjs')
  const desktopOnly = fs.readFileSync(new URL('../../ui/shells/transports.mjs', import.meta.url), 'utf8')
  const methods = [...new Set([...desktopOnly.slice(desktopOnly.indexOf('DESKTOP_ONLY_METHODS'), desktopOnly.indexOf('const unsupportedGroup')).matchAll(/'([A-Za-z]+)'/g)].map(m => m[1]))]
  const commands = new Set()
  for (const name of methods) for (const m of tauri.matchAll(new RegExp(`\\b${name}: [^\\n]*?invoke\\('([a-z0-9_]+)'`, 'g'))) commands.add(m[1])
  assert.ok(commands.size > 40, `掃到的電腦專屬指令只有 ${commands.size} 個`)
  const windowCommands = ['open_chat', 'open_panel', 'close_panels', 'close_chats', 'main_layout', 'show_main', 'shake', 'show_toast', 'open_windows', 'win_ctl', 'set_frame', 'set_close_to_tray', 'term_viewed_stop', 'quit_app']
  for (const c of [...commands, ...windowCommands]) {
    assert.ok(!WEB_SUPPORTED_COMMANDS.includes(c), `${c} 是電腦專屬，不能在網頁「有對應」名單`)
    assert.ok(WEB_UNSUPPORTED_COMMANDS.includes(c), `${c} 要在網頁「回不支援」名單`)
  }
  assert.deepEqual([...WEB_SUPPORTED_COMMANDS], ['open_link', 'store_load', 'store_save', 'settings_patch'])
})

test('#4388 網頁啟動模組：插在頁面最前面、比清單頁腳本先執行，電腦版頁面不含它，重複插入不重複', () => {
  const html = read('pages/list/list.html')
  assert.ok(!html.includes('web-boot'))
  const out = insertWebBoot(html)
  assert.ok(out.includes(WEB_BOOT_SRC))
  assert.equal(out.indexOf(WEB_BOOT_SRC) < out.indexOf('src="list.js"'), true)
  assert.equal(out.indexOf('<script'), out.indexOf(`<script type="module" src="${WEB_BOOT_SRC}">`))
  assert.equal(out.indexOf(WEB_BOOT_SRC) < out.indexOf('<link'), true)
  assert.equal(insertWebBoot(out), out)
  assert.throws(() => insertWebBoot('<html></html>'), /沒有 head/)
  assert.ok(fs.existsSync(path.join(UI, 'pages/list', WEB_BOOT_SRC)))
  assert.match(read('lib/web/web-boot.mjs'), /^import \{ setHost \} from '\.\.\/core\/host\.mjs'\nimport \{ createWebHost \} from '\.\/web-host\.mjs'\n\nsetHost\(createWebHost\(\)\)\n$/)
})

test('#4388 先注入網頁主機、後載殼：同一個行程裡先載網頁啟動模組，殼就是網頁；沒載就是電腦', () => {
  const run = pre => execFileSync(process.execPath, ['--input-type=module', '-e', `${pre}const m = await import(${JSON.stringify(new URL('../../ui/shells/current-shell.mjs', import.meta.url).href)}); console.log(m.shellKind, m.isWeb, m.caps.notifySound, m.caps.desktopWindow)`], { encoding: 'utf8' }).trim()
  const boot = `await import(${JSON.stringify(new URL('../../ui/lib/web/web-boot.mjs', import.meta.url).href)});`
  assert.equal(run(boot), 'web true true false')
  assert.equal(run(''), 'desktop false true true')
})

test('#4388 清單頁接上：網頁時屬性跟著視窗變，電腦與手機照舊套一次', () => {
  const boot = read('pages/list/boot.mjs')
  assert.match(boot, /if \(isWeb\) keepWebAttrs\(document\.documentElement\)\nelse applyPlatformAttrs\(document\.documentElement, attrs\)/)
  assert.match(read('shells/current-shell.mjs'), /export const \{ isPhone, isWeb, caps, attrs, kind: shellKind \} = shellOf\(globalThis, pageHost\)/)
})
