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
import { LINK_MAX_LENGTH, createWebHost, linkAllowed } from '../../ui/lib/web/web-host.mjs'
import { WEB_STORE_KEY } from '../../ui/lib/web/web-save-limit.mjs'
import { WEB_UNSUPPORTED_CODE, WEB_UNSUPPORTED_TEXT } from '../../ui/lib/web/web-errors.mjs'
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

test('#4388 網頁能力表：只有念出、提示音與瀏覽器通知是 true，其餘照單上的表全是 false；選到網頁那一組傳輸', () => {
  assert.deepEqual(Object.entries(capsWeb).filter(([, v]) => v).map(([k]) => k), ['readAloud', 'notifySound', 'browserNotify'])
  for (const k of ['tray', 'desktopWindow', 'autostart', 'guard', 'bridge', 'hostAgents', 'claudeLocalLogs', 'shellSelfUpdate', 'quotaReader', 'taskManager', 'biometric', 'vibrate', 'desktopToast', 'push', 'localSpeech', 'qrShow']) {
    assert.equal(capsWeb[k], false, k)
  }
  assert.equal(transportKindOf(capsWeb), 'web')
  assert.deepEqual(Object.keys(capsWeb), Object.keys(capsDesktop))
  assert.deepEqual(Object.keys(capsWeb), Object.keys(capsAndroid))
  const names = Object.keys(capsDesktop)
  assert.deepEqual(names.slice(names.indexOf('notifySound')).slice(0, 4), ['notifySound', 'browserNotify', 'knownPeers', 'accountRoster'])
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
  assert.equal(DEFAULT_IMPLS.web.relay, DEFAULT_IMPLS.phone.relay)
  for (const [how, fn] of Object.entries(t.relay)) if (how !== 'history') assert.equal(fn, DEFAULT_IMPLS.phone.relay[how], `#5162 只有歷史經過帳本：${how}`)
  for (const how of ['rooms', 'post', 'attach']) assert.equal(DEFAULT_IMPLS.web.rooms[how], DEFAULT_IMPLS.desktop.rooms[how], how)
  for (const how of ['post', 'attach']) assert.equal(t.rooms[how], DEFAULT_IMPLS.desktop.rooms[how], '#5162 只有讀經過帳本，寄照舊')
  assert.equal(t.site, DEFAULT_IMPLS.desktop.site)
  assert.equal(t.photo.fetch, DEFAULT_IMPLS.desktop.photo.fetch)
  assert.equal(t.photo.save, DEFAULT_IMPLS.desktop.photo.save, '#4401 另存在網頁走瀏覽器下載')
  assert.equal(t.accountAuth.supported(), false)
  assert.equal(t.launch, DEFAULT_IMPLS.phone.launch, '#6862 開新夥伴走手機那一套')
  assert.equal(t.partnerOps, DEFAULT_IMPLS.phone.partnerOps, '#6863 管理夥伴走手機那一套')
  assert.equal(t.models, DEFAULT_IMPLS.phone.models)
  assert.equal(t.accountPhone, DEFAULT_IMPLS.phone.accountPhone, '#6864 切換別台帳號走手機那一套')
  assert.equal(t.remoteView, DEFAULT_IMPLS.desktop.remoteView, '#4406 看別台畫面走跟電腦同一組指令')
  const open = { rooms: 1, site: 1, launch: 1, partnerOps: 1, models: 1, remoteView: 1, remoteInput: 1 }
  for (const group of Object.keys(TRANSPORT_METHODS).filter(g => g !== 'relay' && !open[g])) {
    for (const name of TRANSPORT_METHODS[group].filter(n => !(group === 'photo' && (n === 'fetch' || n === 'save')) && !(group === 'accountAuth' && n === 'supported') && !(group === 'accounts' && n !== 'roster') && !(group === 'knownDevices' && n === 'errorText'))) await cleanUnsupported(() => t[group][name]('x', 'y', 'z'))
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

test('#4388 網頁開連結：條件與電腦版 link_allowed 一樣嚴（http／https、有主機、無帳密、無空白與控制字元、不超過 2000 字）', () => {
  const rust = fs.readFileSync(new URL('../../src-tauri/src/lib/system_cmds.rs', import.meta.url), 'utf8')
  assert.match(rust, /url\.len\(\) > 2000/)
  assert.equal(LINK_MAX_LENGTH, 2000)
  const good = ['https://example.com/a?b=1#c', 'http://example.com', 'https://例子.tw/路徑', 'https://example.com:8443/x', `https://example.com/${'a'.repeat(LINK_MAX_LENGTH - 'https://example.com/'.length)}`]
  for (const url of good) assert.equal(linkAllowed(url), true, url)
  const bad = ['https://user:pass@example.com/', 'https://user@example.com/', 'https://:pw@example.com/', 'https://example.com/a b', 'https://example.com/a\tb', 'https://example.com/a\nb', 'https://example.com/a\u0000b', 'https://example.com/a\u0085b', ' https://example.com', `https://example.com/${'a'.repeat(LINK_MAX_LENGTH)}`, 'https://', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://example.com', '不是網址', '', undefined, null, 5, {}]
  for (const url of bad) assert.equal(linkAllowed(url), false, String(url))
})

test('#4388 網頁開連結：瀏覽器擋下新分頁要講白話、不能當成功；預設開法開完把新分頁的 opener 清掉', async () => {
  const opened = []
  const blocked = createWebHost({ storage: memory(), openTab: url => { opened.push(url); return null } })
  await assert.rejects(() => blocked.invoke('open_link', { url: 'https://example.com/a' }), /瀏覽器擋下了新分頁/)
  assert.deepEqual(opened, ['https://example.com/a'])
  const tab = { opener: 'x' }
  const calls = []
  const orig = globalThis.open
  globalThis.open = (...args) => { calls.push(args); return tab }
  try {
    await createWebHost({ storage: memory() }).invoke('open_link', { url: 'https://example.com/b' })
    assert.deepEqual(calls, [['https://example.com/b', '_blank']])
    assert.equal(tab.opener, null)
    globalThis.open = () => null
    await assert.rejects(() => createWebHost({ storage: memory() }).invoke('open_link', { url: 'https://example.com/c' }), /瀏覽器擋下了新分頁/)
    globalThis.open = undefined
    await assert.rejects(() => createWebHost({ storage: memory() }).invoke('open_link', { url: 'https://example.com/d' }), /瀏覽器擋下了新分頁/)
  } finally { globalThis.open = orig }
})

test('#4388 網頁存檔：名稱或欄位叫 __proto__ 也照實存、照實讀、可以刪，不靜默吞掉也不動到原型', async () => {
  const h = createWebHost({ storage: memory() })
  await h.invoke('settings_patch', { name: 'me', patch: { ['__proto__']: { a: 1 }, ok: 2 } })
  const me = JSON.parse(await h.invoke('store_load', { name: 'me' }))
  assert.deepEqual(Object.keys(me).sort(), ['__proto__', 'ok'])
  assert.deepEqual(Object.getOwnPropertyDescriptor(me, '__proto__').value, { a: 1 })
  assert.equal(Object.getPrototypeOf(me), Object.prototype)
  assert.equal({}.a, undefined)
  await h.invoke('settings_patch', { name: 'me', patch: { ['__proto__']: null } })
  assert.deepEqual(Object.keys(JSON.parse(await h.invoke('store_load', { name: 'me' }))), ['ok'])
  const warned = []
  const origWarn = console.warn
  console.warn = (...a) => { warned.push(a.join(' ')) }
  await h.invoke('settings_patch', { name: '__proto__', patch: { x: 1 } })
  await h.invoke('settings_patch', { name: '__proto__', patch: { y: 2 } })
  console.warn = origWarn
  assert.deepEqual(warned, [], '名稱叫 __proto__ 不能讓存檔被當成壞掉')
  assert.deepEqual(JSON.parse(await h.invoke('store_load', { name: '__proto__' })), { x: 1, y: 2 })
  await h.invoke('store_save', { name: '__proto__', text: 'T' })
  assert.equal(await h.invoke('store_load', { name: '__proto__' }), 'T')
  assert.deepEqual(Object.keys(JSON.parse(await h.invoke('store_load', { name: 'me' }))), ['ok'], '改 __proto__ 名稱的檔不動別的檔')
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
  for (const f of walk(UI).filter(f => /\.(m?js|html)$/.test(f) && !f.includes(`${path.sep}lib${path.sep}web${path.sep}`))) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/\b(?:invoke|call)\(\s*['"`]([A-Za-z0-9_]+)['"`]/g)) names.add(m[1])
  }
  for (const n of ['grok_account_switch', 'claude_account_switch', 'minimax_account_switch', 'relay_room_read', 'relay_room_post']) names.add(n)
  return names
}

test('#4388 殼指令兩份名單：畫面上叫得到的每個指令不是「有對應」就是「回不支援」，兩份不重疊、沒有多餘的名字', () => {
  const both = [...WEB_SUPPORTED_COMMANDS, ...WEB_UNSUPPORTED_COMMANDS]
  assert.equal(new Set(both).size, both.length, '同一個名字不能在兩份名單各出現一次')
  const names = scanned()
  assert.deepEqual([...names].filter(n => !both.includes(n)).sort(), [], '這些指令沒歸進網頁指令表的兩份名單')
  assert.deepEqual(both.filter(n => !names.has(n)), [], '名單裡有畫面上已經不叫的指令，請拿掉')
  assert.ok(names.size >= 301, `畫面上掃到的指令只剩 ${names.size} 個，掃描規則可能壞了`)
})

test('#4388 網頁指令表不放電腦專屬指令：電腦專屬傳輸組、視窗與系統匣指令一律在「回不支援」', () => {
  const tauri = read('lib/core/tauri.mjs')
  const desktopOnly = fs.readFileSync(new URL('../../ui/shells/transports.mjs', import.meta.url), 'utf8')
  const methods = [...new Set([...desktopOnly.slice(desktopOnly.indexOf('DESKTOP_ONLY_METHODS'), desktopOnly.indexOf('const unsupportedGroup')).matchAll(/'([A-Za-z]+)'/g)].map(m => m[1]))]
  const commands = new Set()
  for (const name of methods) for (const m of tauri.matchAll(new RegExp(`\\b${name}: [^\\n]*?invoke\\('([a-z0-9_]+)'`, 'g'))) commands.add(m[1])
  assert.ok(commands.size > 40, `掃到的電腦專屬指令只有 ${commands.size} 個`)
  const windowCommands = ['open_chat', 'open_panel', 'close_panels', 'close_chats', 'main_layout', 'show_main', 'shake', 'show_toast', 'open_windows', 'win_ctl', 'set_frame', 'set_close_to_tray', 'term_viewed_stop', 'quit_app']
  const webLogin = ['startup_info', 'auth_status', 'auth_login', 'auth_logout']
  for (const c of [...commands, ...windowCommands].filter(n => !webLogin.includes(n))) {
    assert.ok(!WEB_SUPPORTED_COMMANDS.includes(c), `${c} 是電腦專屬，不能在網頁「有對應」名單`)
    assert.ok(WEB_UNSUPPORTED_COMMANDS.includes(c), `${c} 要在網頁「回不支援」名單`)
  }
  assert.deepEqual(WEB_SUPPORTED_COMMANDS.slice(0, 4), ['open_link', 'store_load', 'store_save', 'settings_patch'])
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
  assert.match(read('lib/web/web-boot.mjs'), /\nsetHost\(host\)\n/)
})

test('#4388 先注入網頁主機、後載殼：同一個行程裡先載網頁啟動模組，殼就是網頁；沒載就是電腦', () => {
  const run = pre => execFileSync(process.execPath, ['--input-type=module', '-e', `${pre}const m = await import(${JSON.stringify(new URL('../../ui/shells/current-shell.mjs', import.meta.url).href)}); console.log(m.shellKind, m.isWeb, m.caps.notifySound, m.caps.desktopWindow)`], { encoding: 'utf8' }).trim()
  const boot = `await import(${JSON.stringify(new URL('../../ui/lib/web/web-boot.mjs', import.meta.url).href)});`
  const config = path.join(UI, 'vendor/web-config.mjs')
  const had = fs.existsSync(config)
  if (!had) fs.writeFileSync(config, 'export const RELAY_URL = "https://relay.example.test"\nexport const ANON_KEY = "anon"\nexport const WEB_VERSION = "0.0.1"\n')
  try { assert.equal(run(boot), 'web true true false') } finally { if (!had) fs.rmSync(config) }
  assert.equal(run(''), 'desktop false true true')
})

test('#4388 清單頁接上：網頁時屬性跟著視窗變，電腦與手機照舊套一次', () => {
  const boot = read('pages/list/boot.mjs')
  assert.match(boot, /if \(isWeb\) keepWebAttrs\(document\.documentElement\)\nelse applyPlatformAttrs\(document\.documentElement, attrs\)/)
  assert.match(read('shells/current-shell.mjs'), /export const \{ isPhone, isWeb, caps, attrs, kind: shellKind \} = shellOf\(globalThis, pageHost\)/)
})
