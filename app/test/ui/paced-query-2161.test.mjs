// #2161：電腦版畫面層的三支定時查詢（新設備卡片、群組清單、啟動設定）。
// 從 ui/pages/list/ 把接線那幾段原文抽出來真的執行：時鐘、定時器、後台與視窗用假的，節奏與前景判斷用真的（paced-query.mjs、page-screen.mjs）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createListPace, createPacedQuery, soonerAfterFails, wakeOnForeground } from '../../ui/lib/core/paced-query.mjs'
import { latestCall } from '../../ui/lib/core/latest-call.mjs'
import * as lp from '../../ui/lib/launch/launcher-poll.mjs'
import { pageScreen, windowScreen } from '../../ui/shells/page-screen.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const launchState = read('launch-state.mjs'), coreRoster = read('core-roster.mjs'), adsTerms = read('ads-terms.mjs')
const tabsPrefs = read('use-tabs-prefs.mjs'), chatOpen = read('chat-open.mjs')
const line = (src, start) => { const l = src.split('\n').find(x => x.trim().startsWith(start)); assert.ok(l, `找得到「${start}」`); return l }
const block = (src, from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, `找得到「${from}」到「${to}」`); return src.slice(a, b) }

const CODE = [
  line(coreRoster, 'const rosterScreen'),
  block(coreRoster, 'export const roomsPace', '\n}\n') + '\n}',
  'const listScreen = windowScreen(pageScreen, windowApi.mainVisible)',
  line(launchState, 'export const listSeen'),
  line(launchState, 'const listShown'),
  line(launchState, 'export const replacePace'),
  block(launchState, 'let launchersDelay', 'export const piSetup'),
  line(adsTerms, 'if (!info.shot) { void refreshKnown()'),
  line(tabsPrefs, 'setInterval(() => void roomsPace.tick'),
  line(tabsPrefs, "void refreshRooms('start')"),
  'void launchersLoop()',
  block(chatOpen, 'export async function openPanel', 'export async function closePanel'),
  line(chatOpen, 'export const activateTab'),
  'return { openPanel, activateTab, refreshLaunchersOnBell }',
].join('\n').replace(/^export /gm, '')

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }

async function boot({ visible = true, phone = false, unread = false, launchersFail = null, roomsFail = null } = {}) {
  const realNow = Date.now
  let t = 1_000_000
  Date.now = () => t
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  globalThis.document = doc
  globalThis.window = new EventTarget()
  const n = { candidates: 0, rooms: 0, launchers: 0 }
  const win = { visible }
  const timers = []   // { f, ms, at, repeat }
  const add = repeat => (f, ms) => { timers.push({ f, ms, at: t + ms, repeat }); return timers.length }
  const sess = { wins: [], panelWins: [] }, ui = { mode: 'merged', panel: {}, active: '' }
  const env = {
    createPacedQuery, listPace: createListPace({ restHidden: phone }), soonerAfterFails, roomIdOf: id => id, wakeOnForeground, latestCall, windowScreen, pageScreen, ...lp,
    windowApi: { mainVisible: async () => win.visible, openPanel: async () => {} },
    sess, ui, info: { shot: false }, setInterval: add(true), setTimeout: add(false),
    refreshKnown: async () => {}, replaceFlow: { load: async () => { n.candidates++ } },
    launchApi: { launchers: async () => { n.launchers++; if (launchersFail?.on) throw new Error('launchers HTTP 403 forbidden'); return {} } },
    splitMachines: () => ({ launchers: {}, machines: {} }), remoteLaunchers: {}, remoteMachines: {}, launchersSeen: {},
    roomPollCounter: { hit() {} }, roomBells: { noteRefresh() {} }, hub: { refresh: async () => { n.rooms++ }, read: async () => {}, missed: () => roomsFail?.on === true, anyUnread: () => unread },
    cardGate: async () => new Set(), openedRooms: new Set(), chatShownId: async () => false, sync() {}, pushLog() {},
    panelItem: () => true, normalizeCatKey: k => k, panelTabId: k => `panel:${k}`, openChatTab: () => ({}), enterChatPane: () => {}, pane: {}, heldForKey: () => false,
    shellApi: { showMain: async () => {} }, sizes: { setting: {} }, panelTitle: () => '', emit() {},
    core: { markRead() {} }, isRoomChat: () => false,
  }
  const page = new Function(...Object.keys(env), CODE)(...Object.values(env))
  await settle()
  // 時鐘往前走，到期的定時器照順序執行
  const advance = async ms => {
    const end = t + ms
    for (;;) {
      const next = timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      t = next.at
      if (next.repeat) next.at += next.ms; else timers.splice(timers.indexOf(next), 1)
      next.f()
      await settle()
    }
    t = end
  }
  const focus = async () => { globalThis.window.dispatchEvent(new Event('focus')); await settle() }
  const visibility = async state => { doc.visibilityState = state; doc.dispatchEvent(new Event('visibilitychange')); await settle() }
  const during = async ms => { const before = { ...n }; await advance(ms); return Object.fromEntries(Object.keys(n).map(k => [k, n[k] - before[k]])) }
  const done = () => { Date.now = realNow; delete globalThis.document; delete globalThis.window }
  return { n, win, sess, ui, page, advance, during, focus, visibility, done }
}

const HOUR = 3_600_000
const run = (name, opts, body) => test(name, async () => { const h = await boot(opts); try { await body(h) } finally { h.done() } })

run('啟動時三支各查一次', {}, async h => {
  assert.deepEqual(h.n, { candidates: 1, rooms: 1, launchers: 1 })
})

run('看得到：新設備卡片每小時 6 次，群組清單與啟動設定每小時 60 次', {}, async h => {
  assert.deepEqual(await h.during(HOUR), { candidates: 6, rooms: 60, launchers: 60 })
})

run('主視窗藏起來（網頁可見狀態沒變）：啟動設定與群組清單每小時各 12 次，新設備卡片 2 次', { visible: false }, async h => {
  assert.deepEqual(await h.during(HOUR), { candidates: 2, rooms: 12, launchers: 12 })
})

run('新設備取代卡片的節奏器：看不到時放慢到 30 分鐘', { visible: false }, async h => {
  assert.equal((await h.during(HOUR)).candidates, 2)
  h.win.visible = true
  await h.focus()
  assert.equal((await h.during(HOUR)).candidates, 6)
})

const down = { on: false }
run('#7804 群組讀不到：10 秒起越問越慢，回到每分鐘一次；讀到了照原本的間隔', { roomsFail: down }, async h => {
  down.on = true
  await h.advance(60_000)
  const seen = []
  for (let i = 0; i < 24; i++) seen.push((await h.during(10_000)).rooms)
  assert.deepEqual(seen.slice(0, 7), [1, 0, 1, 0, 0, 0, 1])
  assert.equal(seen.reduce((a, b) => a + b), 5)
  down.on = false
  await h.advance(60_000)
  assert.equal((await h.during(HOUR)).rooms, 60)
})

test('新設備取代卡片的節奏器接線：replacePace 有帶 shown 與 hiddenMs', () => {
  const l = line(launchState, 'export const replacePace')
  assert.ok(l.includes('shown: listShown'))
  assert.ok(l.includes('hiddenMs: () => listPace.hidden(listPace.floor(30 * 60_000))'))
})

run('#8823 手機在背景：三支都停，有未讀也停；回到前景各補一次，之後照原節奏', { visible: false, phone: true, unread: true }, async h => {
  assert.deepEqual(await h.during(3 * HOUR), { candidates: 0, rooms: 0, launchers: 0 })
  const before = { ...h.n }
  h.win.visible = true
  await h.focus()
  assert.deepEqual(h.n, { candidates: before.candidates + 1, rooms: before.rooms + 1, launchers: before.launchers + 1 })
  assert.deepEqual(await h.during(HOUR), { candidates: 6, rooms: 60, launchers: 60 })
})

run('#8823 電腦藏起來時有未讀的群組照舊每分鐘查', { visible: false, unread: true }, async h => {
  assert.equal((await h.during(HOUR)).rooms, 60)
})

run('分開模式的設定視窗開著：主視窗藏起來也照 60 秒查啟動設定', { visible: false }, async h => {
  h.sess.panelWins = ['setting']
  assert.equal((await h.during(HOUR)).launchers, 60)
})

run('回到前景（取得焦點）三支立刻補查；30 秒內來回切換不重複', { visible: false }, async h => {
  await h.advance(100_000)
  await h.advance(35_000)   // 距上一輪定時查詢超過 30 秒
  const before = { ...h.n }
  h.win.visible = true
  for (let i = 0; i < 20; i++) await h.focus()
  assert.deepEqual(h.n, { candidates: before.candidates + 1, rooms: before.rooms + 1, launchers: before.launchers + 1 })
})

run('回到前景：群組清單距上次查詢滿 30 秒也立刻補', {}, async h => {
  await h.advance(45_000)
  const before = h.n.rooms
  await h.focus(); await h.focus()
  assert.equal(h.n.rooms, before + 1)
})

run('網頁可見狀態變回看得到也會補查', {}, async h => {
  await h.advance(45_000)
  const before = { ...h.n }
  await h.visibility('hidden')
  assert.deepEqual(h.n, before, '變成看不到不查')
  await h.visibility('visible')
  assert.deepEqual(h.n, { candidates: before.candidates + 1, rooms: before.rooms + 1, launchers: before.launchers + 1 })
})

run('沒有焦點事件就叫回視窗：下一輪定時器發現看得到了，啟動設定恢復 60 秒', { visible: false }, async h => {
  await h.advance(70_000)
  h.win.visible = true
  const first = await h.during(60_000)
  assert.equal(first.launchers, 1)
  assert.equal((await h.during(HOUR)).launchers, 60)
})

run('打開設備頁、切回設備頁分頁：新設備卡片立刻補查', {}, async h => {
  await h.advance(45_000)
  let before = h.n.candidates
  await h.page.openPanel('setting', 'look'); await settle()
  assert.equal(h.n.candidates, before, '別的設定頁不查')
  await h.page.openPanel('setting', 'devices'); await h.page.openPanel('setting', 'devices'); await settle()
  assert.equal(h.n.candidates, before + 1)
  await h.advance(45_000)
  before = h.n.candidates
  h.page.activateTab('someone'); await settle()
  assert.equal(h.n.candidates, before, '切到別的分頁不查')
  h.page.activateTab('panel:setting'); await settle()
  assert.equal(h.n.candidates, before + 1)
})

run('#4291 第 14 項 打開設備頁、切回設備頁分頁：各台的啟動設定也立刻補查，別的設定頁不查', {}, async h => {
  await h.advance(45_000)
  let before = h.n.launchers
  await h.page.openPanel('setting', 'look'); await settle()
  assert.equal(h.n.launchers, before)
  await h.page.openPanel('setting', 'devices'); await settle()
  assert.equal(h.n.launchers, before + 1)
  await h.advance(45_000)
  before = h.n.launchers
  h.page.activateTab('someone'); await settle()
  assert.equal(h.n.launchers, before)
  h.page.activateTab('panel:setting'); await settle()
  assert.equal(h.n.launchers, before + 1)
})

run('門鈴剛刷新過啟動設定：緊接著回到前景不再打一次', {}, async h => {
  await h.advance(45_000)
  h.page.refreshLaunchersOnBell(); await settle()
  const before = h.n.launchers
  await h.focus()
  assert.equal(h.n.launchers, before)
})

run('#4927 啟動設定門鈴重抓抵扣定時地板：鈴後不到一分鐘的定時輪不重抓，滿一分鐘補抓', {}, async h => {
  await h.advance(50_000)
  assert.equal(h.n.launchers, 1, '沒有門鈴時照舊每分鐘抓一次')
  h.page.refreshLaunchersOnBell(); await settle()
  assert.equal(h.n.launchers, 2, '門鈴重抓一次')
  await h.advance(50_000)
  assert.equal(h.n.launchers, 2, '距門鈴重抓 50 秒還不抓')
  await h.advance(10_000)
  assert.equal(h.n.launchers, 3, '距門鈴重抓滿一分鐘補抓')
})

test('#4927 啟動設定被後台擋：定時器切細檢查也不破壞退避，查到恢復 60 秒', async () => {
  const fail = { on: true }
  const info = console.info; console.info = () => {}
  const h = await boot({ launchersFail: fail })
  try {
    assert.equal(h.n.launchers, 1, '啟動先查一次，被擋')
    await h.advance(110_000)
    assert.equal(h.n.launchers, 1, '退避 120 秒未到不重打')
    await h.advance(20_000)
    assert.equal(h.n.launchers, 2, '滿 120 秒重打一次，退避拉到 240 秒')
    await h.advance(220_000)
    assert.equal(h.n.launchers, 2, '退避 240 秒未到不重打')
    await h.advance(10_000)
    assert.equal(h.n.launchers, 3, '滿 240 秒重打一次，退避拉到 300 秒')
    fail.on = false
    await h.advance(300_000)
    assert.equal(h.n.launchers, 4, '滿 300 秒重打，查到')
    await h.advance(60_000)
    assert.equal(h.n.launchers, 5, '查到後恢復 60 秒一輪')
  } finally { console.info = info; h.done() }
})

test('#4927 啟動設定定時查詢接線：shownMs 每次重算退避間隔，10 秒計時器呼叫 launchersPace.tick', () => {
  const pace = line(launchState, 'export const launchersPace')
  assert.ok(pace.includes('shownMs: () => listPace.ms(launchersDelay)'), '看得到時間隔跟退避走，門鈴重抓抵扣地板')
  assert.ok(pace.includes('hiddenMs: () => listPace.hidden(listPace.floor(LAUNCHERS_HIDDEN_POLL_MS))'), '藏起來 5 分鐘，補漏模式跟著放慢（#8823）')
  assert.ok(launchState.includes('setTimeout(() => void launchersLoop(), LAUNCHERS_TICK_MS)'), '定時器切細，抵扣後最晚約 65 秒補抓')
  assert.ok(launchState.includes('export async function refreshLaunchers() {\n  launchersPace.mark()'), '門鈴等所有重抓入口都先 mark，抵扣才成立')
})
