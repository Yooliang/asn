import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'
import { makeHost, setHost } from '../../ui/lib/core/host.mjs'
import { injectSource, tableFor } from '../smoke/smoke-inject.mjs'
import { storeWithMe } from '../smoke/smoke-me.mjs'
import { MAX_PINS } from '../../ui/lib/chat/chat-pins.mjs'
import { MAX_PROJECT_CHATS } from '../../ui/lib/roster/projects.mjs'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
const realTimeout = globalThis.setTimeout
for (const timer of ['setInterval', 'setTimeout']) {
  const real = globalThis[timer]
  globalThis[timer] = (fn, ms, ...a) => { const t = real(fn, timer === 'setTimeout' && ms >= 1000 && ms <= 5000 ? 5 : ms, ...a); t.unref?.(); return t }
}
for (const k of ['window', 'document', 'navigator', 'location', 'localStorage', 'Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle', 'addEventListener', 'removeEventListener']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue

const pid = n => `p_${String(n).padStart(20, '0')}`
const buddy = (n, name, o = {}) => ({ name, partner_id: pid(n), engine: 'claude', status: 'online', last_active_at: new Date().toISOString(), ...o })
const pc = (id, name, agents, o = {}) => ({ id, name, kind: 'pc', agents: agents.filter(a => a.status !== 'offline'), offline_agents: agents.filter(a => a.status === 'offline'), ...o })
const table = tableFor({ name: 'removed', page: 'pages/list/list.html', state: { signedIn: true, partnerTab: true } })
Object.assign(table, {
  auth_status: { signed_in: true, email: 'a@b.c' },
  relay_inbox: { messages: [] },
  relay_rooms: { rooms: [{ id: 'g1', name: '產品小組', members: [], mine: [], last_seq: 0, created_at: new Date().toISOString() }] },
  store_load: storeWithMe(table, { winMode: 'merged', tabDim: 'device', groupDim: 'status', deviceSynced: true, deviceRev: 1000 }),
})
;(0, eval)(injectSource(table))
const tauri = globalThis.__TAURI__ ?? win.__TAURI__, { core: port } = tauri
globalThis.__TAURI__ = tauri
const real = port.invoke, back = { prefs: { order: [], shown: [], removed: [], rev: 1000 }, prefsDown: false, inboxDown: false, sent: [] }
const home = pc('HOME', '家用機', [buddy(1, '小甲'), buddy(2, '小乙'), buddy(3, '小丙'), buddy(4, '阿封', { status: 'offline', archived: true })])
const old = on => pc('OLD', '舊筆電', [buddy(9, '老王', on ? {} : { status: 'offline' })])
const phone = on => ({ id: 'TEL', name: '我的手機', kind: 'phone', agents: [], asn: on ? [{ window_name: '我的手機', version: '0.4.19', status: 'online' }] : [] })
let list = async () => ({ members: [home, old(true), phone(false)] })
port.invoke = async (cmd, args) => {
  if (cmd === 'relay_list') return list()
  if (cmd === 'relay_inbox' && back.inboxDown) throw new Error('network')
  if (cmd === 'auth_device_prefs_get') { if (back.prefsDown) throw new Error('HTTP 500'); return { prefs: structuredClone(back.prefs) } }
  if (cmd === 'auth_device_prefs_set') {
    back.sent.push(structuredClone(args.prefs.removed))
    if (args.prefs.rev <= back.prefs.rev) return { prefs: structuredClone(back.prefs), stale: true }
    back.prefs = structuredClone(args.prefs)
    return { prefs: structuredClone(back.prefs), stale: false }
  }
  if (cmd === 'auth_projects_get') return { projects: null, owner: 'account-a', same: false }
  if (cmd === 'auth_chat_pins_get') return { pins: null, owner: 'account-a' }
  if (cmd === 'auth_projects_set') return { projects: { ...args.projects, at: 1 } }
  if (cmd === 'auth_chat_pins_set') return { pins: args.pins }
  return real(cmd, args)
}
setHost(makeHost(tauri))
const rest = (ms = 60) => new Promise(r => realTimeout(r, ms))
const until = async (ok, what) => { const end = Date.now() + 8000; while (!ok()) { if (Date.now() > end) assert.fail(`等不到：${what}`); await rest(15) } }

const prefs = await import('../../ui/pages/list/startup-prefs.mjs')
const roster = await import('../../ui/pages/list/core-roster.mjs')
await import('../../ui/pages/list/chat-open.mjs')
const { useTabsPrefs } = await import('../../ui/pages/list/use-tabs-prefs.mjs')
const projectMenu = await import('../../ui/pages/list/project-menu.mjs')
const buddyMenu = await import('../../ui/pages/list/buddy-menu.mjs')
const { mergePins, pinChat } = await import('../../ui/lib/chat/chat-pins.mjs')
const { mergeProjects, moveToProject, projectOf } = await import('../../ui/lib/roster/projects.mjs')
const { core, dims } = roster
const page = Vue.effectScope().run(() => useTabsPrefs())
const read = async members => { if (members) list = async () => ({ members }); await core.refreshRoster(); await rest() }
const removedElsewhere = async (...keys) => { back.prefs = { ...back.prefs, removed: keys, rev: Math.max(Date.now(), back.prefs.rev + 1) }; await prefs.devSync.pull(); await rest() }
const names = () => page.partnerGroups.value.flatMap(g => g.items.map(f => f.nick))
const chat = n => `HOME/${pid(n)}`

test('#8489 別台移除之後，手上的舊名單和早就在路上的名單都不能讓它回來；之後讀到真的在線才回來，並告訴其他設備', async () => {
  await read()
  assert.ok(roster.friends.value.some(f => f.id === `OLD/${pid(9)}` && f.status === 'online'))
  let arrive
  list = () => new Promise(r => { arrive = () => r({ members: [home, old(true), phone(false)] }) })
  const late = core.refreshRoster()
  await rest()
  back.sent.length = 0
  await removedElsewhere('OLD')
  assert.deepEqual(prefs.devPrefs.deviceRemoved, ['OLD'])
  arrive(); await late; await rest()
  assert.deepEqual(prefs.devPrefs.deviceRemoved, ['OLD'], '移除之前就發出去的名單')
  list = () => new Promise(r => { arrive = () => r({ members: [home, old(true), phone(false)] }) })
  const older = core.refreshRoster()
  await read([home, old(false), phone(false)])
  assert.deepEqual([prefs.devPrefs.deviceRemoved, back.prefs.removed, back.sent], [['OLD'], ['OLD'], []])
  prefs.devPrefs.deviceRemoved = []
  await rest()
  prefs.devPrefs.deviceRemoved = ['OLD']
  await rest()
  await read()
  arrive(); await older; await rest()
  assert.deepEqual(prefs.devPrefs.deviceRemoved, ['OLD'], '先問的名單比後問的晚到')
  await read([home, old(true), phone(false)])
  assert.deepEqual(prefs.devPrefs.deviceRemoved, [])
  await until(() => back.prefs.removed.length === 0, '後台也解除')
})

test('#8489 手機沒有夥伴，移除後重新在用也會自己回來', async () => {
  await read([home, old(false), phone(false)])
  await removedElsewhere('OLD', 'TEL')
  await read()
  assert.deepEqual(prefs.devPrefs.deviceRemoved, ['OLD', 'TEL'])
  await read([home, old(false), phone(true)])
  assert.deepEqual(prefs.devPrefs.deviceRemoved, ['OLD'])
  await until(() => back.prefs.removed.join() === 'OLD', '後台只解除手機')
})

test('#8489 一台回來的同時，別台剛移除另一台：兩邊的改動都留著，讀不到設備設定時先不動', async () => {
  await read([home, old(false), phone(false)])
  await removedElsewhere('TEL')
  back.sent.length = 0
  back.prefs = { ...back.prefs, removed: ['TEL', 'OLD'], rev: Math.max(Date.now(), back.prefs.rev + 1) }
  back.prefsDown = true
  await read([home, old(false), phone(true)])
  assert.deepEqual([prefs.devPrefs.deviceRemoved, back.sent], [['TEL'], []])
  back.prefsDown = false
  await read()
  assert.deepEqual(prefs.devPrefs.deviceRemoved, ['OLD'])
  await until(() => back.prefs.removed.join() === 'OLD', '後台留著剛移除的那台')
  assert.deepEqual(back.sent, [['OLD']])
})

test('#8489 移除的設備：手機寬度、LINE 外觀、不分頁、依廠商、依狀態都不列它的夥伴，人數也不算；沒移除時照列', async () => {
  const width = roster.win.width, skin = prefs.skin.value
  const looks = [
    ['手機寬度', { tabDim: 'device' }, 390, 'aero', 'HOME'], ['手機寬度依廠商', { tabDim: 'engine' }, 390, 'aero', 'claude'],
    ['LINE 外觀', { tabDim: 'device' }, 1200, 'line', 'HOME'], ['不分頁', { tabDim: 'none' }, 1200, 'aero', 'all'],
    ['依廠商', { tabDim: 'engine' }, 1200, 'aero', 'claude'], ['依狀態', { tabDim: 'status' }, 1200, 'aero', 'active'],
  ]
  const look = async ([, d, w, s, tab]) => {
    Object.assign(dims, { groupDim: 'engine', groupPicked: true }, d)
    prefs.skin.value = s; roster.win.width = w
    await Vue.nextTick(); page.tab.value = tab; await Vue.nextTick()
    return [names().includes('老王'), page.dev.value.all.reduce((n, t) => n + t.total, 0)]
  }
  const here = async () => { const out = {}; for (const l of looks) out[l[0]] = await look(l); return out }
  try {
    prefs.devPrefs.deviceRemoved = []
    await read([home, old(false), phone(false)])
    const before = await here()
    for (const [what, [seen]] of Object.entries(before)) assert.equal(seen, true, what)
    prefs.devPrefs.deviceRemoved = ['OLD']
    const after = await here()
    for (const [what, [seen, total]] of Object.entries(after)) assert.deepEqual([seen, before[what][1] - total], [false, 1], what)
  } finally { roster.win.width = width; prefs.skin.value = skin }
})

test('#8489 移除的設備還有未讀：「對話」頁和最上面的「未讀」照樣找得到', async () => {
  const f = core.friends.get(`OLD/${pid(9)}`)
  f.unread = 2
  core.emit('state')
  Object.assign(dims, { tabDim: 'engine', groupDim: 'status', groupPicked: true })
  await Vue.nextTick()
  page.tab.value = 'claude'
  await Vue.nextTick()
  assert.deepEqual(prefs.devPrefs.deviceRemoved, ['OLD'])
  assert.ok(page.chatRows.value.some(x => x.id === f.id))
  assert.equal(page.chatsUnreadN.value, 2)
  assert.deepEqual(page.partnerGroups.value.filter(g => g.items.some(x => x.id === f.id)).map(g => g.label), ['未讀'])
  f.unread = 0
})

const T = Date.now() - 1e6
const inProject = chats => ({ projects: [{ id: 'website001', name: '官網', born: T, at: T }], removed: [], members: chats.map((c, i) => ({ chat: c, project: 'website001', at: T + i })), rev: 3 })
const gone = n => Array.from({ length: n }, (_, i) => chat(1000 + i))
const kept = [chat(1), chat(2), chat(4), `OLD/${pid(9)}`, 'room:g1']

test('#8489 刪除專案說的數字：名單上看得到的加已封存的，早就不在的和移除的設備上的不算', async () => {
  await roster.refreshRooms()
  await read()
  prefs.projects.value = inProject([...kept, ...gone(50)])
  projectMenu.openProjectHead('website001', {})
  projectMenu.pickProjectMenu('remove')
  assert.equal(projectMenu.projectDlg.count, 4)
  projectMenu.closeProjectDlg()
})

test('#8489 專案滿 300 個：名單、封存、群組都找不到的最舊那筆讓位；名單讀不到或還沒讀到就一筆都不清', async () => {
  const full = inProject([...kept, ...gone(MAX_PROJECT_CHATS - kept.length)])
  const put = () => { projectMenu.openProjectPick(chat(3), { x: 0, y: 0 }); projectMenu.pickProjectMenu('website001') }
  const held = () => prefs.projects.value.members.filter(m => m.project === 'website001').map(m => m.chat)
  const waits = async (what, off, on) => {
    prefs.projects.value = structuredClone(full)
    await off(); put()
    assert.deepEqual([held().length, held().includes(chat(3)), held().includes(chat(1000))], [MAX_PROJECT_CHATS, false, true], what)
    await on()
  }
  const listing = list
  await waits('名單讀不到', async () => { list = async () => { throw new Error('network') }; await core.refreshRoster() }, async () => { list = listing; await read() })
  await waits('名單讀不到但信收得到', async () => { list = async () => { throw new Error('network') }; await core.refreshRoster(); await core.pull('test') }, async () => { list = listing; await read() })
  await waits('斷線', async () => { back.inboxDown = true; await core.pull('test') }, async () => { back.inboxDown = false; await core.pull('test') })
  await waits('後台回空的名單', () => read([]), async () => { list = listing; await read() })
  await waits('群組讀不到', async () => { roster.hub.st.err = true }, async () => { roster.hub.st.err = false })
  await waits('群組還沒讀', async () => { roster.hub.st.loaded = false }, async () => { roster.hub.st.loaded = true })
  await waits('沒登入時群組只有一部分', async () => { roster.hub.st.signed = false }, async () => { roster.hub.st.signed = true })
  prefs.projects.value = structuredClone(full)
  put()
  assert.deepEqual([held().length, held().includes(chat(3)), held().includes(chat(1000)), held().includes(chat(1001))], [MAX_PROJECT_CHATS, true, false, true])
  for (const c of kept) assert.ok(held().includes(c), c)
})

test('#8489 後台說封存了、但這次名單沒帶上那位：專案歸屬和釘選照樣留著', async () => {
  await read([{ ...home, archived_keys: [pid(1000)] }, old(false), phone(false)])
  assert.equal(roster.chatGone()(chat(1000)), false)
  assert.equal(roster.chatGone()(chat(1001)), true)
})

test('#8489 釘滿 50 個：選單沒有變灰，按了就讓最舊的不在名單的那筆讓位；都還在名單上才說釘滿', async () => {
  const pin = ids => ({ pins: ids.map((id, i) => ({ id, at: T + i })), unpinned: [], rev: 3 })
  const target = roster.friends.value.find(f => f.id === chat(3))
  await read()
  await buddyMenu.openBuddyMenu(target, { clientX: 0, clientY: 0 })
  prefs.chatPins.value = pin([chat(1), ...gone(MAX_PINS - 1)])
  assert.equal(buddyMenu.buddyPin.value.ok, true)
  buddyMenu.buddyMenuTogglePin()
  const ids = prefs.chatPins.value.pins.map(p => p.id)
  assert.deepEqual([ids.length, ids.includes(chat(3)), ids.includes(chat(1)), ids.includes(chat(1000)), ids.includes(chat(1001))], [MAX_PINS, true, true, true, false], '後台說封存的那位留著')
  prefs.chatPins.value = pin([chat(1), ...gone(MAX_PINS - 1)])
  await buddyMenu.openRoomMenu({ chatId: 'room:g1', name: '產品小組' }, { clientX: 0, clientY: 0 })
  assert.equal(buddyMenu.roomPin.value.ok, true)
  buddyMenu.roomMenuTogglePin()
  assert.equal(prefs.isChatPinned('room:g1'), true)
  prefs.chatPins.value = pin(Array.from({ length: MAX_PINS }, (_, i) => chat(100 + i)))
  await read([{ ...home, agents: [...home.agents, ...Array.from({ length: MAX_PINS }, (_, i) => buddy(100 + i, `夥伴${i}`))] }, old(false), phone(false)])
  await buddyMenu.openBuddyMenu(target, { clientX: 0, clientY: 0 })
  assert.equal(buddyMenu.buddyPin.value.ok, false)
})

test('#8489 讓位之後跟還沒更新的另一台合併：讓掉的不會被帶回來，也不會換成別的對話被擠掉', () => {
  const isGone = c => gone(MAX_PROJECT_CHATS).includes(c)
  const full = inProject([...kept, ...gone(MAX_PROJECT_CHATS - kept.length)])
  const next = moveToProject(full, chat(3), 'website001', Date.now(), isGone).state
  for (const m of [mergeProjects(next, full), mergeProjects(full, next)]) {
    assert.deepEqual([m.over.chats, projectOf(m.state, chat(3)), projectOf(m.state, chat(1000))], [0, 'website001', ''])
    for (const c of kept) assert.equal(projectOf(m.state, c), 'website001')
  }
  const pins = { pins: [chat(1), ...gone(MAX_PINS - 1)].map((id, i) => ({ id, at: T + i })), unpinned: [], rev: 1 }
  const pinned = pinChat(pins, chat(3), Date.now(), isGone).state
  for (const m of [mergePins(pinned, pins), mergePins(pins, pinned)]) assert.deepEqual([chat(1), chat(3), chat(1000)].map(id => m.pins.some(p => p.id === id)), [true, true, false])
})
