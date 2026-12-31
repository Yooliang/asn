import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createListPace, createPacedQuery, soonerAfterFails } from '../../ui/lib/core/paced-query.mjs'
import { pageScreen, windowScreen } from '../../ui/shells/page-screen.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const coreRoster = read('core-roster.mjs'), tabsPrefs = read('use-tabs-prefs.mjs')
const line = (src, start) => { const l = src.split('\n').find(x => x.trim().startsWith(start)); assert.ok(l, `找得到「${start}」`); return l }

const MIN = 60_000

async function boot({ unread = false } = {}) {
  const realNow = Date.now
  let t = 1_000_000
  Date.now = () => t
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  globalThis.window = new EventTarget()
  const win = { visible: true, unread }
  const n = { rooms: 0 }
  const code = [line(coreRoster, 'const rosterScreen'), line(coreRoster, 'export const roomsPace'), 'return roomsPace'].join('\n').replace(/^export /gm, '')
  const env = {
    createPacedQuery, listPace: createListPace(), soonerAfterFails, roomFails: 0, windowScreen, pageScreen,
    hub: { anyUnread: () => win.unread, awaitingReads: async () => assert.fail('沒放慢時不用看有沒有人還沒讀') },
    windowApi: { mainVisible: async () => win.visible },
    sess: { wins: [], panelWins: [] },
    refreshRooms: async () => { n.rooms++ },
  }
  const roomsPace = new Function(...Object.keys(env), code)(...Object.values(env))
  roomsPace.mark()
  const minutes = async count => {
    const before = n.rooms
    for (let i = 0; i < count; i++) { t += MIN; await roomsPace.tick() }
    return n.rooms - before
  }
  const done = () => { Date.now = realNow; delete globalThis.document; delete globalThis.window }
  return { n, win, roomsPace, minutes, advance: ms => { t += ms }, done }
}

test('群組清單定時查詢：視窗藏起來放慢到 5 分鐘，回前景補查', async () => {
  const h = await boot()
  try {
    assert.equal(await h.minutes(60), 60, '看得到：每分鐘一次')
    h.win.visible = false
    assert.equal(await h.minutes(60), 12, '藏起來：每 5 分鐘一次')
    assert.equal(await h.minutes(4), 0, '藏起來：5 分鐘內不查')
    h.win.visible = true
    const before = h.n.rooms
    h.advance(40_000)
    await h.roomsPace.wake()
    assert.equal(h.n.rooms, before + 1, '回前景補查一次')
  } finally { h.done() }
})

test('#8529 視窗藏起來、有群組未讀：照每分鐘查，讀完回 5 分鐘', async () => {
  const h = await boot({ unread: true })
  try {
    h.win.visible = false
    assert.equal(await h.minutes(10), 10)
    h.win.unread = false
    assert.equal(await h.minutes(60), 12)
  } finally { h.done() }
})

test('#4927 群組門鈴重抓抵扣定時地板：鈴後不到一分鐘的定時輪不重抓，滿一分鐘補抓', async () => {
  const h = await boot()
  try {
    const tick10 = async () => { h.advance(10_000); await h.roomsPace.tick() }
    for (let i = 0; i < 6; i++) await tick10()
    assert.equal(h.n.rooms, 1, '沒有門鈴時照舊每分鐘抓一次')
    for (let i = 0; i < 5; i++) await tick10()
    h.roomsPace.mark()
    await tick10()
    assert.equal(h.n.rooms, 1, '門鈴剛重抓過，緊接著的定時輪不重抓')
    for (let i = 0; i < 4; i++) await tick10()
    assert.equal(h.n.rooms, 1, '距門鈴重抓 50 秒還不抓')
    await tick10()
    assert.equal(h.n.rooms, 2, '距門鈴重抓滿一分鐘補抓')
  } finally { h.done() }
})

test('群組清單定時查詢接線：名單視窗交進 rosterScreen 與 5 分鐘，10 秒計時器呼叫 roomsPace.tick', () => {
  const pace = line(coreRoster, 'export const roomsPace')
  assert.ok(pace.includes('rosterScreen.refresh()') && pace.includes('rosterScreen.visible()'), 'shown 取自 rosterScreen')
  assert.ok(pace.includes('const ms = roomFails > 0 ? 60_000 : listPace.ms(60_000)') && pace.includes('soonerAfterFails(roomFails, ms)'), '看得到時兩次定時抓取至少隔一分鐘，門鈴重抓抵扣地板')
  assert.ok(pace.includes('hiddenMs: () => listPace.hidden(hub.anyUnread() ? 60_000 : listPace.floor(5 * 60_000))'), '藏起來 5 分鐘（補漏模式跟著放慢，#8823），有群組未讀時一分鐘')
  const timer = line(tabsPrefs, 'setInterval(() => void roomsPace.tick')
  assert.ok(timer.includes('10_000'), '定時器切細，抵扣後最晚約 65 秒補抓')
  assert.ok(!tabsPrefs.includes("refreshRooms('timer')"), '計時器不再直接呼叫 refreshRooms')
  assert.ok(coreRoster.includes("export async function refreshRooms(why = 'other') {\n  roomsPace.mark()"), '門鈴等所有重抓入口都先 mark，抵扣才成立')
})
