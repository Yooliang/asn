import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { splitMachines } from '../../ui/lib/device/remote-machines.mjs'
import { createDeviceSync } from '../../ui/lib/device/device-sync.mjs'
import { createPinsSync } from '../../ui/lib/chat/pins-sync.mjs'
import { createProjectsSync } from '../../ui/lib/roster/projects-sync.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { latestCall } from '../../ui/lib/core/latest-call.mjs'
import { createDmState, withPairs } from '../../ui/lib/chat/pair-transport.mjs'
import { RESUME_FLOOR_MS, createListPace, createPacedQuery, soonerAfterFails, wakeOnForeground } from '../../ui/lib/core/paced-query.mjs'
import { SYNC_SLOW_MS } from '../../ui/lib/core/sync-loop.mjs'
import * as launcherPoll from '../../ui/lib/launch/launcher-poll.mjs'
import { roomChatId, roomIdOf } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { bellJobs, createRoomBellGate } from '../../ui/lib/rooms/bell-rooms.mjs'
import { createCardGate, createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { LIST_SLOW_MS, PACE_EVENT, PACE_SLOW } from '../../ui/lib/web/web-pace.mjs'
import { windowScreen } from '../../ui/shells/page-screen.mjs'
import { linkWorld, ME, settle, until } from '../helpers/web-link-rig.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const PULLS = ['list', 'rooms', 'launchers', 'devices', 'pins', 'projects']
const HUMAN = '~u:u1'
const NORMAL_HOUR = { list: 60, rooms: 60, launchers: 60, devices: 30, pins: 30, projects: 30 }
const SLOW_HOUR = { list: 12, rooms: 12, launchers: 12, devices: 6, pins: 6, projects: 6 }

const read = f => fs.readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const roster = read('core-roster.mjs'), launch = read('launch-state.mjs'), prefs = read('startup-prefs.mjs'), chat = read('chat-open.mjs')
const line = (src, start) => { const l = src.split('\n').find(x => x.trim().startsWith(start)); assert.ok(l, `找得到「${start}」`); return l }
const block = (src, from, to) => { const a = src.indexOf(from), b = to ? src.indexOf(to, a) : src.length; assert.ok(a >= 0 && b > a, `找得到「${from}」到「${to}」`); return src.slice(a, b) }
const CODE = [
  read('list-screen.mjs').split('\n').filter(l => !l.startsWith('import ')).join('\n'),
  block(prefs, 'export const listPace', 'export const me ='),
  line(roster, 'const rosterScreen'),
  block(roster, 'export const core = new AsnCore', 'bindRustEvents('),
  block(roster, 'const cardGate ='),
  line(launch, 'export const listSeen'),
  line(launch, 'const listShown'),
  block(launch, 'let launchersDelay', 'export const piSetup'),
  line(read('ads-terms.mjs'), 'if (!info.shot) { void refreshKnown()'),
  line(read('use-tabs-prefs.mjs'), 'setInterval(() => void roomsPace.tick'),
  "void refreshRooms('start')",
  'void launchersLoop()',
  block(chat, 'export const bellTaps', "core.on('relay-presence'"),
  line(chat, "core.on('relay-pace'"),
  'return { core, refreshRooms }',
].join('\n').replace(/^export /gm, '')

function openPage(tab) {
  const { time } = tab
  const n = { list: 0, rooms: 0, launchers: 0, devices: 0, pins: 0, projects: 0, inbox: 0, reads: 0, cards: 0 }
  const paces = []
  const watchers = new Set()
  const talk = { messages: [{ seq: 1, from: 'x:amei', relation: 'other', from_kind: 'human', body: '早', at: '1969-12-31T00:00:00Z' }], readBy: 0 }
  const hit = (k, v) => async () => { n[k] += 1; return typeof v === 'function' ? v() : v }
  const room = () => ({ id: 'g1', name: '小組', last_seq: talk.messages.length, mine: [{ member: HUMAN, unread: talk.unread ?? 0 }], members: [{ member: HUMAN, label: '我', member_kind: 'human', mine: true }] })
  const readRoom = args => { n.reads += 1; return { messages: talk.messages.filter(m => m.seq > args.since), reads: talk.messages.filter(m => m.relation === 'mine').map(m => ({ seq: m.seq, read_count: talk.readBy, read_total: 2 })), wakes: [] } }
  const hub = createRoomHub({ invoke: async () => ({}), groupApi: { confirmList: async () => { n.cards += 1; return { confirms: [] } } }, selfNode: ME.id, windowName: '網頁', now: time.now, visible: async () => tab.visible, watched: async () => tab.visible && talk.unread === undefined, roomApi: { rooms: hit('rooms', () => { if (talk.down) throw new Error('HTTP 500'); return { rooms: [room()] } }), read: async args => readRoom(args), post: async () => ({}) } })
  const every = (fn, ms) => { const again = () => { fn(); time.set(again, ms) }; time.set(again, ms) }
  const synced = make => o => make({ ...o, now: time.now, schedule: time.set, clear: time.clear })
  const env = {
    ...launcherPoll, bellJobs, createRoomBellGate: o => createRoomBellGate({ ...o, now: time.now, setTimer: time.set, clearTimer: time.clear }), createCardGate, latestCall, soonerAfterFails, splitMachines, wakeOnForeground, windowScreen, SYNC_SLOW_MS, roomChatId, roomIdOf, hub,
    createPacedQuery: o => createPacedQuery({ ...o, now: time.now }), caps: { push: false }, createListPace: o => createListPace({ ...o, now: time.now }),
    createDeviceSync: synced(createDeviceSync), createPinsSync: synced(createPinsSync), watch() {}, devPrefs: {}, chatPins: { value: {} }, chatPinsOwner: { value: '' }, createProjectsSync: synced(createProjectsSync), projects: { value: {} }, projectsOwner: { value: '' }, notify() {},
    authApi: { status: async () => ({ signed_in: true }), getDevicePrefs: hit('devices', { prefs: null }), setDevicePrefs: async () => ({}), getChatPins: hit('pins', { pins: null }), setChatPins: async () => ({}), getProjects: hit('projects', { projects: null }), setProjects: async () => ({}) },
    pageScreen: { visible: () => tab.visible, onVisibility: fn => { watchers.add(fn); return () => watchers.delete(fn) }, onFocus: () => {} }, pageNetwork: null,
    windowApi: { mainVisible: async () => true }, sess: { wins: [], panelWins: [] }, info: { node: ME.id, window_name: '網頁', old_names: [], poll_ms: 2 * MIN, roster_ms: MIN }, isPhone: false, isWeb: true, PHONE_BACKLOG_AFTER_MS: 0, chatShownId: async () => false, chatWatchedId: async () => false,
    AsnCore: class extends AsnCore { constructor(o) { super({ ...o, now: time.now, log: () => {} }) } },
    transport: { list: hit('list', { members: [] }), inbox: hit('inbox', { messages: [] }), ack: async () => {}, readSync: async () => ({ marks: {} }), sentStatus: async () => [] },
    chatsStore: { load: async () => null, save: async () => {} }, saveHealth: { watchStore: (_, s) => s, saveAgain() {} }, WEB_SAVE_LIMIT: undefined,
    dm: createDmState(), createDmState, withPairs, roomPollCounter: { hit() {} }, openedRooms: new Set([roomChatId('g1')]), sync() {}, pushLog() {}, remoteLaunchers: {}, remoteMachines: {}, launchersSeen: { value: 'loading' },
    launchApi: { launchers: hit('launchers', {}) }, refreshKnown: async () => {}, replacePace: { tick: async () => {}, wake: async () => {} }, setInterval: every, setTimeout: time.set, Date: { now: time.now },
  }
  const page = new Function(...Object.keys(env), CODE)(...Object.values(env))
  void tab.host.listen('relay-bell', p => page.core.emit('relay-bell', p))
  void tab.host.listen(PACE_EVENT, p => { paces.push(p); page.core.emit('relay-pace', p) })
  return {
    ...page, tab, n, paces, talk, pace: p => page.core.emit('relay-pace', p),
    pulls: () => Object.fromEntries(PULLS.map(k => [k, n[k]])),
    unread: () => hub.rowOf('g1').unread, slow: () => paces.at(-1)?.list_ms > 0,
    say: async () => { talk.messages.push({ seq: talk.messages.length + 1, from: HUMAN, relation: 'mine', from_kind: 'human', body: '嗨', at: new Date(time.now()).toISOString() }); talk.readBy = 1; await hub.refresh(); await hub.read('g1', { force: true }) },
    show: on => { tab.show(on); for (const fn of [...watchers]) fn() },
  }
}

const TOPIC = 'realtime:relay-bell-web'
const joinBell = bell => bell.push({ event: 'phx_reply', topic: TOPIC, payload: { status: 'ok' } })
const ring = (bell, kind) => bell.push({ event: 'broadcast', payload: { event: 'bell', payload: { kind } } })

async function open(t, { tabs = 1, link = true, bell = true, ...options } = {}) {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const w = linkWorld(options)
  w.pages = []
  t.after(async () => { w.end(); for (const p of w.pages) await p.core.stop() })
  for (let i = 0; i < tabs; i += 1) {
    const p = openPage(w.tab())
    w.pages.push(p)
    await p.core.start()
    await settle()
  }
  if (link) await w.sockets[0].accept()
  if (bell) for (const b of w.bells) joinBell(b)
  await settle()
  w.pass = async (ms, step = 5000) => {
    for (let left = ms; left > 0; left -= step) {
      for (const p of w.pages) await p.tab.time.pass(Math.min(step, left))
      t.mock.timers.tick(Math.min(step, left))
      await settle(2)
    }
  }
  w.during = async (p, ms, run = () => w.pass(ms)) => { const from = { ...p.n }; await run(); await settle(); return Object.fromEntries(Object.keys(p.n).map(k => [k, p.n[k] - from[k]])) }
  w.pullsIn = async (p, ms, run) => { const got = await w.during(p, ms, run); return Object.fromEntries(PULLS.map(k => [k, got[k]])) }
  return w
}
const slowed = async (t, options) => {
  const w = await open(t, options)
  await w.pass(2 * MIN)
  assert.deepEqual(w.pages.map(p => p.slow()), w.pages.map(() => true))
  return w
}
const once = Object.fromEntries(PULLS.map(k => [k, 1]))
const none = Object.fromEntries(PULLS.map(k => [k, 0]))
const NONE_LIST = { mail_ms: 10 * MIN, for_ms: 150_000, pull: false }

test('#8010 連線與名單門鈴都好：名單、群組清單、啟動設定每小時 12 次，設備順序、釘選、專案 6 次，收信照舊 6 次', async t => {
  const w = await slowed(t)
  await w.pass(10 * MIN)
  const got = await w.during(w.pages[0], HOUR)
  assert.deepEqual(got, { ...SLOW_HOUR, inbox: 6, reads: 0, cards: 0 })
  assert.deepEqual(w.pages[0].paces.at(-1), { ...PACE_SLOW, list_ms: LIST_SLOW_MS })
})

test('#8010 連線好、名單門鈴沒接上：六樣照原節奏，只有收信放慢', async t => {
  const w = await open(t, { bell: false })
  await w.pass(10 * MIN)
  const got = await w.during(w.pages[0], HOUR)
  assert.deepEqual(got, { ...NORMAL_HOUR, inbox: 6, reads: 0, cards: 0 })
})

test('#8010 放慢中名單門鈴斷：六樣各立刻補一次、回原節奏，收信不多抓；接回後 30 秒內再放慢，並補上斷掉那段', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  const from = p.n.inbox
  assert.deepEqual(await w.pullsIn(p, 0, () => w.bells[0].drop(1006)), once)
  assert.deepEqual([p.n.inbox, p.paces.at(-1)], [from, NONE_LIST])
  assert.deepEqual(await w.pullsIn(p, 10 * MIN), { list: 10, rooms: 10, launchers: 10, devices: 5, pins: 5, projects: 5 })
  p.tab.bellRetry()
  await settle()
  joinBell(w.bells.at(-1))
  assert.equal(p.slow(), false)
  const back = await w.pullsIn(p, 0, async () => { await until(() => p.slow(), 10); for (let i = 0; i < 6 && !p.slow(); i += 1) await w.pass(5000) })
  assert.equal(p.slow(), true)
  assert.ok(PULLS.every(k => back[k] >= 1), JSON.stringify(back))
})

test('#8010 放慢中常駐連線斷：六樣各立刻補一次，收信也補一次，之後照原節奏', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  const from = p.n.inbox
  assert.deepEqual(await w.pullsIn(p, 0, () => w.sockets[0].drop(1006)), once)
  assert.equal(p.n.inbox, from + 1)
  assert.deepEqual(await w.pullsIn(p, 10 * MIN), { list: 10, rooms: 10, launchers: 10, devices: 5, pins: 5, projects: 5 })
})

test('#8010 超過 150 秒沒再收到通知：六樣自己回原節奏', async t => {
  const w = await open(t, { env: {}, link: false })
  const [p] = w.pages
  await w.pass(MIN)
  p.pace({ ...PACE_SLOW, list_ms: LIST_SLOW_MS })
  await settle()
  assert.deepEqual(await w.pullsIn(p, 2 * MIN), none)
  assert.deepEqual(await w.pullsIn(p, 20 * MIN), { list: 20, rooms: 20, launchers: 20, devices: 10, pins: 10, projects: 10 })
})

test('#8010 登出：回原節奏，六樣都不補拉', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  assert.deepEqual(await w.pullsIn(p, 0, () => p.tab.signOut()), none)
  assert.equal(p.slow(), false)
})

test('#8010 放慢中名單門鈴響：名單與群組清單馬上抓，不等五分鐘', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  await w.pass(MIN)
  assert.deepEqual(await w.pullsIn(p, 0, () => ring(w.bells[0], 'roster')), { ...none, list: 1, rooms: 1 })
})

test('#8010 十分鐘內自己發過言、還有人沒讀：群組照每分鐘看；滿十分鐘就回五分鐘', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  await p.say()
  const got = await w.during(p, 9 * MIN)
  assert.deepEqual([got.rooms, got.reads, got.list], [9, 9, 2])
  await w.pass(6 * MIN)
  assert.equal((await w.during(p, 20 * MIN)).rooms, 4)
})

test('#8529 放慢中有群組未讀：照每分鐘看群組清單，別台讀完最慢一分鐘就消；都讀完回五分鐘', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  p.talk.unread = 2
  await w.during(p, 0, () => ring(w.bells[0], 'roster'))
  const got = await w.during(p, 10 * MIN)
  assert.deepEqual([got.rooms, got.list], [10, 2])
  p.talk.unread = 0
  await w.pass(MIN + 10_000)
  assert.equal(p.unread(), 0)
  assert.equal((await w.during(p, HOUR)).rooms, 12)
})

test('#8010 放慢中群組讀不到：10 秒起再試、最慢每分鐘一次；讀到了回五分鐘一次', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  p.talk.down = true
  await w.during(p, 0, () => ring(w.bells[0], 'roster'))
  const seen = []
  for (let i = 0; i < 24; i += 1) seen.push((await w.during(p, 10_000)).rooms)
  assert.deepEqual(seen.slice(0, 7), [1, 0, 1, 0, 0, 0, 1])
  assert.equal(seen.reduce((a, b) => a + b), 5)
  p.talk.down = false
  await w.pass(MIN)
  assert.deepEqual([p.slow(), (await w.during(p, HOUR)).rooms], [true, 12])
})

test('#8010 都讀過了，或那個群組沒在看：群組不用每分鐘看', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  await p.say()
  p.talk.readBy = 2
  await w.pass(2 * MIN)
  assert.ok((await w.during(p, 8 * MIN)).rooms <= 2)
  const hub = createRoomHub({ invoke: async () => ({}), groupApi: {}, selfNode: ME.id, windowName: '網頁', visible: async () => false, roomApi: { rooms: async () => ({ rooms: [{ id: 'g1', last_seq: 1, mine: [{ member: HUMAN }], members: [] }] }), read: async () => ({}) } })
  await hub.refresh()
  hub.st.logs.g1 = [{ k: 'me', seq: 1, t: Date.now(), rd: { n: 0, total: 2 } }]
  assert.equal(await hub.awaitingReads(), false)
})

test('#8010 兩個分頁：沒拿連線的也放慢；它自己的門鈴斷掉時只有它回快', async t => {
  const w = await slowed(t, { tabs: 2 })
  const [lead, other] = w.pages
  assert.equal(w.sockets.length, 1)
  w.bells.find(b => b.tab === other.tab).drop(1006)
  await settle()
  await w.pass(MIN)
  assert.deepEqual([lead.slow(), other.slow()], [true, false])
  const from = other.pulls()
  assert.deepEqual(await w.pullsIn(lead, 10 * MIN), { list: 2, rooms: 2, launchers: 2, devices: 1, pins: 1, projects: 1 })
  assert.deepEqual(Object.fromEntries(PULLS.map(k => [k, other.n[k] - from[k]])), { list: 10, rooms: 10, launchers: 10, devices: 5, pins: 5, projects: 5 })
})

test('#8010 看不到三分鐘再切回來：設備順序、釘選、專案各補一次；不到兩分鐘不補', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  const away = async ms => { p.show(false); await w.pass(ms); const from = p.pulls(); p.show(true); await settle(); return [p.n.devices - from.devices, p.n.pins - from.pins, p.n.projects - from.projects] }
  assert.deepEqual(await away(3 * MIN), [1, 1, 1])
  assert.deepEqual(await away(MIN), [0, 0, 0])
})

test('#8010 通知沒帶 list_ms（現在的電腦與手機）：六樣照原節奏，恢復時也不多補', async t => {
  const w = await open(t, { env: {}, link: false })
  const [p] = w.pages
  await w.pass(10 * MIN)
  const got = await w.during(p, HOUR, async () => { for (let i = 0; i < 60; i += 1) { p.pace(NONE_LIST); await w.pass(MIN) } })
  assert.deepEqual(got, { ...NORMAL_HOUR, inbox: 6, reads: 0, cards: 0 })
  assert.deepEqual(await w.pullsIn(p, 0, () => p.pace({ mail_ms: null, for_ms: 0, pull: true })), none)
})

const RESUME = { mail_ms: 10 * MIN, for_ms: 3 * HOUR, pull: false, list_ms: LIST_SLOW_MS, resume_ms: 10 * MIN }
const resumed = async t => {
  const w = await open(t, { env: {}, link: false })
  const [p] = w.pages
  await w.pass(MIN)
  assert.deepEqual(await w.pullsIn(p, 0, async () => p.pace(RESUME)), once, '轉成補漏模式時各補一次')
  return [w, p]
}

test('#8823 補漏模式：六樣不自己問，看得到、看不到都一樣；收信照 mail_ms', async t => {
  const [w, p] = await resumed(t)
  await w.pass(10 * MIN)
  assert.deepEqual(await w.during(p, HOUR), { ...none, inbox: 6, reads: 0, cards: 0 })
  p.show(false)
  await settle()
  assert.deepEqual(await w.pullsIn(p, 40 * MIN), none, '看不到時不會比看得到問得勤')
  assert.match(line(roster, 'export const roomsPace'), /hiddenMs: \(\) => listPace\.hidden\(hub\.anyUnread\(\) \? 60_000 : listPace\.floor\(5 \* 60_000\)\) \}\)/, '群組清單看不到時也跟著放慢（測試頁的主視窗永遠算看得到，這裡另外釘住）')
  assert.match(fs.readFileSync(new URL('../../ui/lib/core/core-timers.mjs', import.meta.url), 'utf8'), /hiddenMs: \(\) => listPace\?\.hidden\(listPace\.floor\(ROSTER_HIDDEN_MS\)\) \?\? ROSTER_HIDDEN_MS/, '名單看不到時也跟著放慢')
})

test('#8823 放慢訊號沒帶補漏、或 mail_ms 沒放慢：照 #8010 的節奏', async t => {
  const w = await open(t, { env: {}, link: false })
  const [p] = w.pages
  await w.pass(MIN)
  const { resume_ms: _, ...old } = RESUME
  p.pace(old)
  await settle()
  await w.pass(10 * MIN)
  assert.deepEqual(await w.pullsIn(p, HOUR), SLOW_HOUR)
  p.pace({ ...RESUME, mail_ms: null })
  await settle()
  await w.pass(10 * MIN)
  assert.deepEqual(await w.pullsIn(p, HOUR), SLOW_HOUR)
})

test('#8823 補漏說哪幾樣變了：只重抓那幾樣，不認得的字略過，只帶這幾個字的通知不會把放慢關掉', async t => {
  const [w, p] = await resumed(t)
  const during = async run => { const from = p.pulls(); await run(); await settle(); const now = p.pulls(); return Object.fromEntries(PULLS.map(k => [k, now[k] - from[k]])) }
  assert.deepEqual(await during(async () => p.pace({ changed: ['rooms'] })), { ...none, rooms: 1 })
  assert.deepEqual(await during(async () => p.pace({ ...RESUME, changed: ['roster', 'launchers', 'device_prefs', 'chat_pins', 'projects'] })), { ...once, rooms: 0 })
  assert.deepEqual(await during(async () => p.pace({ changed: ['不認得', 7], pending: 'rooms' })), none)
  await w.pass(10 * MIN)
  assert.deepEqual(await w.during(p, HOUR), { ...none, inbox: 6, reads: 0, cards: 0 }, '名單和收信都還在放慢')
})

test('#8823 剛轉成補漏模式那一則又帶了變了哪幾樣：各只抓一次', async t => {
  const w = await open(t, { env: {}, link: false })
  const [p] = w.pages
  await w.pass(MIN)
  assert.deepEqual(await w.pullsIn(p, 0, async () => p.pace({ ...RESUME, changed: ['rooms', 'roster'] })), once)
})

test('#8823 補漏模式有期限：for_ms 到了沒再收到就回原節奏；新設備取代、帳號名單也有人聽', () => {
  let t = 0
  const pace = createListPace({ now: () => t })
  const heard = []
  for (const k of ['replace', 'accounts']) pace.onChanged(k, () => heard.push(k))
  pace.set(RESUME)
  assert.equal(pace.resuming(), true)
  assert.equal(pace.ms(5 * MIN), RESUME_FLOOR_MS)
  assert.equal(pace.ms(5 * MIN, SYNC_SLOW_MS), RESUME_FLOOR_MS)
  assert.equal(pace.floor(5 * MIN), RESUME_FLOOR_MS)
  pace.set({ pending: ['replace'], changed: ['accounts', 'replace'] })
  assert.deepEqual(heard, ['accounts', 'replace'], '同一樣只叫一次')
  const fresh = createListPace({ now: () => t })
  const got = []
  fresh.onTurn(() => got.push('turn'))
  for (const k of ['rooms', 'perm_req']) fresh.onChanged(k, () => got.push(k))
  fresh.set({ ...RESUME, changed: ['rooms'], pending: ['perm_req'] })
  assert.deepEqual(got, ['turn', 'perm_req'], '剛轉成補漏那一則：變了的已經隨整份重抓，待辦還是要去領')
  t = 3 * HOUR + 1
  assert.equal(pace.resuming(), false)
  assert.equal(pace.ms(5 * MIN), 5 * MIN)
  pace.set({ mail_ms: 10 * MIN, for_ms: HOUR, list_ms: 15 * MIN })
  assert.deepEqual([pace.resuming(), pace.ms(5 * MIN), pace.floor(5 * MIN)], [false, 15 * MIN, 5 * MIN], '只放慢名單時，看不到的間隔、帳號名單照舊')
  const devices = read('use-devices-voice.mjs')
  assert.match(launch, /replacePace = createPacedQuery\(\{[^\n]*shownMs: \(\) => \(listPace\.resuming\(\) \? 30 \* 60_000 : 10 \* 60_000\)/)
  assert.match(launch, /listPace\.onTurn\(\(\) => void replacePace\.wake\(true\)\)\nlistPace\.onChanged\('replace', \(\) => void replacePace\.wake\(true\)\)/)
  assert.match(devices, /listPace\.onTurn\(accountsAgain\)\n\s*listPace\.onChanged\('accounts', accountsAgain\)/)
})

test('#8823 常駐連線說啟動設定、設備順序、釘選、群組已讀變了：整頁只重抓那一樣', async t => {
  const w = await open(t, { env: {}, link: false })
  const [p] = w.pages
  await w.pass(MIN)
  const quiet = { ...none, inbox: 0, reads: 0, cards: 0 }
  const bell = async kind => { await w.pass(MIN); return w.during(p, 0, async () => { p.core.emit('relay-bell', { kind, rev: 9, room: 'g1', read_seq: 1 }); await settle() }) }
  assert.deepEqual(await bell('launchers'), { ...quiet, launchers: 1 })
  assert.deepEqual(await bell('device_prefs'), { ...quiet, devices: 1 })
  assert.deepEqual(await bell('chat_pins'), { ...quiet, pins: 1 })
  assert.deepEqual(await bell('room_seen'), { ...quiet, rooms: 1 })
})

test('#8918 補漏接住時名單類的保底是兩小時，網頁收信保底也是兩小時：改成更長會讓別台的變動拖太久', async () => {
  const { CAUGHT_MAIL_MS, PACE_CAUGHT } = await import('../../ui/lib/web/web-pace.mjs')
  assert.equal(RESUME_FLOOR_MS, 2 * HOUR)
  assert.equal(CAUGHT_MAIL_MS, 2 * HOUR)
  assert.equal(PACE_CAUGHT.mail_ms, 2 * HOUR)
  let t = 0
  const pace = createListPace({ now: () => t })
  pace.set({ ...PACE_CAUGHT, list_ms: 5 * MIN })
  assert.equal(pace.ms(5 * MIN), 2 * HOUR, '補漏接住時，五分鐘問一次的改成兩小時')
  assert.equal(pace.ms(3 * HOUR), 3 * HOUR, '本來就比兩小時慢的照舊')
})
