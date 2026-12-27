import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'
import { makeHost, setHost } from '../../ui/lib/core/host.mjs'
import { injectSource, tableFor } from '../smoke/smoke-inject.mjs'
import { storeWithMe } from '../smoke/smoke-me.mjs'
import { ROOM_GROUP_LABEL } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { addProject, moveToProject } from '../../ui/lib/roster/projects.mjs'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
const realTimeout = globalThis.setTimeout
for (const name of ['setInterval', 'setTimeout']) {
  const real = globalThis[name]
  globalThis[name] = (fn, ms, ...a) => { const t = real(fn, ms, ...a); t.unref?.(); return t }
}
for (const k of ['window', 'document', 'navigator', 'location', 'localStorage', 'Node', 'Element', 'HTMLElement', 'Event', 'CustomEvent', 'MouseEvent', 'getComputedStyle', 'addEventListener', 'removeEventListener']) {
  const v = k === 'window' ? win : win[k]
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' && !/^[A-Z]/.test(k) ? v.bind(win) : v, configurable: true, writable: true })
}
globalThis.Vue = Vue

const NOW = Date.now(), at = h => new Date(NOW - h * 3_600_000).toISOString()
const room = (id, name, hours, unread) => ({ id, name, members: [{ member: '~u:me', name: '我', member_kind: 'human' }], mine: [{ member: '~u:me', unread }], last_seq: 5, last_body: '最後一句', last_at: at(hours), created_at: at(900) })
const kept = addProject(null, '官網', { at: 10, id: 'website001' })
const project = moveToProject(kept.state, 'room:g1', 'website001', 20).state
const table = tableFor({ name: 'projects', page: 'pages/list/list.html', state: { signedIn: true, partnerTab: true } })
Object.assign(table, {
  auth_status: { signed_in: true, email: 'a@b.c' },
  relay_rooms: { rooms: [room('g1', '產品小組', 1, 0), room('g2', '舊群組', 9, 2)] },
  store_load: storeWithMe(table, { winMode: 'merged', tabDim: 'status', groupDim: 'project', groupPicked: true, projects: project, projectOrder: ['website001'], chatPins: { pins: [{ id: 'room:g1', at: 5 }], unpinned: [], rev: 1 }, chatPinsOwner: 'account-a' }),
})
;(0, eval)(injectSource(table))
const tauri = globalThis.__TAURI__ ?? win.__TAURI__, { core } = tauri
globalThis.__TAURI__ = tauri
let saved = null, gate = null
const stored = {}
const real = core.invoke, calls = [], answers = { owner: 'account-a' }
core.invoke = async (cmd, args) => {
  calls.push([cmd, structuredClone(args ?? null)])
  if (cmd === 'settings_patch') Object.assign(stored, structuredClone(args.patch))
  if (gate && /^auth_(projects|chat_pins)_get$/.test(cmd)) await gate
  if (cmd === 'store_load' && Object.values(args ?? {}).includes('me') && saved) return JSON.stringify(saved)
  if (cmd === 'auth_projects_get') return { projects: null, owner: answers.owner, same: false }
  if (cmd === 'auth_chat_pins_get') return { pins: null, owner: answers.owner }
  if (cmd === 'auth_chat_pins_set') return { pins: args.pins, stale: false, rate_limited: false }
  if (cmd === 'auth_projects_set') return { projects: { ...args.projects, at: 1 }, stale: false, rate_limited: false, too_large: false }
  return real(cmd, args)
}
setHost(makeHost(tauri))
const until = async (ok, ms = 8000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) return false; await new Promise(r => realTimeout(r, 25)) } return true }

const prefs = await import('../../ui/pages/list/startup-prefs.mjs')
const roster = await import('../../ui/pages/list/core-roster.mjs')
await import('../../ui/pages/list/chat-open.mjs')
const { useTabsPrefs } = await import('../../ui/pages/list/use-tabs-prefs.mjs')
const { terms } = await import('../../ui/pages/list/ads-terms.mjs')
const { withTermRows } = await import('../../ui/pages/list/term-rows.mjs')
const page = Vue.effectScope().run(() => withTermRows(useTabsPrefs()))

const plan = () => page.partnerGroups.value.map(g => [g.label, g.items.map(f => f.nick)])
const setCalls = () => calls.filter(c => c[0] === 'auth_projects_set')

test('名單頁一開就跟後台對專案：這台原有的送上去，並記下是哪個帳號的', async () => {
  assert.equal(await until(() => setCalls().length >= 1 && prefs.projectsOwner.value), true, '同步沒有啟動')
  assert.deepEqual(setCalls()[0][1].projects.projects.map(p => p.name), ['官網'])
  assert.equal(prefs.projectsOwner.value, 'account-a')
})

test('寬版分頁依狀態、分組依專案：群組列在專案裡，所在那一頁的頁籤有紅點、不變淡', async () => {
  assert.equal(await until(() => roster.roomRows.value.length === 2), true)
  page.tab.value = 'active'
  assert.deepEqual(plan(), [['官網', ['產品小組']]])
  page.tab.value = 'idle'
  assert.deepEqual(plan().map(([label, names]) => [label, names.filter(n => n === '舊群組')]), [['未分類', ['舊群組']]])
  const tab = key => page.dev.value.all.find(t => t.key === key)
  assert.equal(tab('active').empty, false)
  assert.equal(tab('idle').unread, 2)
})

test('窄版分組依專案：群組只在專案裡出現一次，不另外多一段「群組對話」', () => {
  const width = roster.win.width
  try {
    roster.win.width = 390
    const groups = plan()
    assert.equal(groups.some(([label]) => label === ROOM_GROUP_LABEL), false)
    assert.deepEqual(groups.flatMap(([, names]) => names).filter(n => ['產品小組', '舊群組'].includes(n)).sort(), ['產品小組', '舊群組'].sort())
    roster.dims.groupDim = 'device'
    assert.equal(plan().some(([label]) => label === ROOM_GROUP_LABEL), true)
  } finally { roster.win.width = width; roster.dims.groupDim = 'project' }
})

test('#7594 這台開著終端：窄版、寬版名單都列得出來，換到對話分頁不列', () => {
  const width = roster.win.width, tab = page.tab.value
  const shown = () => page.partnerGroups.value.flatMap(g => (g.terms ?? []).map(t => t.termId))
  terms.rows = [{ id: '5', profile: 'codex', folder: '專案', title: 'codex #5', state: 'idle' }]
  try {
    page.tab.value = 'idle'
    assert.deepEqual(shown(), ['5'])
    page.tab.value = 'chats'
    assert.deepEqual(shown(), [])
    roster.win.width = 390
    assert.deepEqual(shown(), ['5'])
  } finally { terms.rows = []; roster.win.width = width; page.tab.value = tab }
})

test('改了專案：存進這台的設定，也送到後台', async () => {
  calls.length = 0
  prefs.projects.value = addProject(prefs.projects.value, '後台', { at: Date.now(), id: 'backend001' }).state
  prefs.projectOrder.value = ['backend001', 'website001']
  const names = v => v?.projects?.map(p => p.name).sort()
  assert.equal(await until(() => stored.projects?.projects?.length === 2 && stored.projectOrder?.length === 2), true, '專案沒有存到這台')
  assert.deepEqual([names(stored.projects), stored.projectOrder, stored.projectsOwner], [['官網', '後台'].sort(), ['backend001', 'website001'], 'account-a'])
  assert.equal(await until(() => setCalls().length >= 1), true, '改了專案沒有排同步')
  assert.deepEqual(names(setCalls().at(-1)[1].projects), ['官網', '後台'].sort())
})

test('專案跟著帳號走：換了帳號，畫面和這台的存檔一起換成那個帳號的', async () => {
  answers.owner = 'account-b'
  calls.length = 0
  prefs.projects.value = addProject(prefs.projects.value, '第三個', { at: Date.now(), id: 'third00001' }).state
  assert.equal(await until(() => prefs.projectsOwner.value === 'account-b'), true)
  assert.deepEqual(prefs.projects.value.projects, [])
  assert.equal(await until(() => calls.some(c => c[0] === 'settings_patch' && c[1].patch.projectsOwner === 'account-b' && c[1].patch.projects.projects.length === 0)), true)
  assert.deepEqual(setCalls(), [])
})

test('釘選也跟著帳號走：換了帳號，畫面和這台的存檔都不留前一個帳號的，也不送上去', async () => {
  assert.deepEqual(prefs.chatPins.value.pins.map(p => p.id), ['room:g1'])
  calls.length = 0
  prefs.togglePinChat('room:g2')
  assert.equal(await until(() => prefs.chatPinsOwner.value === 'account-b'), true)
  assert.deepEqual(prefs.chatPins.value.pins, [])
  assert.equal(await until(() => calls.some(c => c[0] === 'settings_patch' && c[1].patch.chatPinsOwner === 'account-b' && c[1].patch.chatPins.pins.length === 0)), true)
  assert.deepEqual(calls.filter(c => c[0] === 'auth_chat_pins_set'), [])
})

test('重開頁：存檔裡記著是哪個帳號的，後台回別的帳號就把兩份都清空，也不送上去', async () => {
  saved = { projects: project, projectsOwner: 'account-a', chatPins: { pins: [{ id: 'room:g1', at: 5 }], unpinned: [], rev: 1 }, chatPinsOwner: 'account-a' }
  answers.owner = 'account-c'
  calls.length = 0
  let open
  gate = new Promise(ok => { open = ok })
  const again = await import('../../ui/pages/list/startup-prefs.mjs?reopen')
  assert.deepEqual([again.projects.value.projects.length, again.chatPins.value.pins.length], [1, 1])
  open()
  assert.equal(await until(() => again.projectsOwner.value === 'account-c' && again.chatPinsOwner.value === 'account-c'), true)
  await until(() => false, 300)
  assert.deepEqual([again.projects.value.projects, again.chatPins.value.pins], [[], []])
  assert.deepEqual(calls.filter(c => c[0] === 'auth_projects_set' || c[0] === 'auth_chat_pins_set'), [])
})
