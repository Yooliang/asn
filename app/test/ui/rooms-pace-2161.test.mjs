import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createPacedQuery } from '../../ui/lib/core/paced-query.mjs'
import { pageScreen, windowScreen } from '../../ui/shells/page-screen.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const coreRoster = read('core-roster.mjs'), tabsPrefs = read('use-tabs-prefs.mjs')
const line = (src, start) => { const l = src.split('\n').find(x => x.trim().startsWith(start)); assert.ok(l, `找得到「${start}」`); return l }

const MIN = 60_000

async function boot() {
  const realNow = Date.now
  let t = 1_000_000
  Date.now = () => t
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  globalThis.window = new EventTarget()
  const win = { visible: true }
  const n = { rooms: 0 }
  const code = [line(coreRoster, 'const rosterScreen'), line(coreRoster, 'export const roomsPace'), 'return roomsPace'].join('\n').replace(/^export /gm, '')
  const env = {
    createPacedQuery, windowScreen, pageScreen,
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

test('群組清單定時查詢接線：名單視窗交進 rosterScreen 與 5 分鐘，60 秒計時器呼叫 roomsPace.tick', () => {
  const pace = line(coreRoster, 'export const roomsPace')
  assert.ok(pace.includes('rosterScreen.refresh()') && pace.includes('rosterScreen.visible()'), 'shown 取自 rosterScreen')
  assert.ok(pace.includes('hiddenMs: 5 * 60_000'), '藏起來 5 分鐘')
  const timer = line(tabsPrefs, 'setInterval(() => void roomsPace.tick')
  assert.ok(timer.includes('60_000'))
  assert.ok(!tabsPrefs.includes("refreshRooms('timer')"), '計時器不再直接呼叫 refreshRooms')
})
