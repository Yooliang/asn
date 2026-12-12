import assert from 'node:assert/strict'
import test from 'node:test'
import { createSyncLoop } from '../../ui/lib/core/sync-loop.mjs'
import { startCloudPoll } from '../../ui/lib/account/cloud-invite.mjs'
import { windowScreen } from '../../ui/shells/page-screen.mjs'

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)) }

function realScreen() {
  const win = { on: true }
  const live = new Set()
  const base = { visible: () => true, onVisibility: fn => { live.add(fn); return () => live.delete(fn) } }
  const screen = windowScreen(base, async () => win.on)
  return { win, live, screen }
}

function syncLoopOn(screen) {
  const timers = []
  const n = { pulls: 0 }
  const shown = async () => { await screen.refresh(); return screen.visible() }
  const loop = createSyncLoop({
    schedule: fn => { timers.push(fn); return timers.length },
    clear: () => {},
    everyMs: 120_000,
    pull: async () => { n.pulls++ },
    shown,
    onVisible: screen.onVisibility,
  })
  const tick = async () => { timers.shift()(); await settle() }
  return { loop, n, tick }
}

test('帳號層同步：叫回視窗的那一輪只拉一次（真的 windowScreen，refresh 會當場通知監聽）', async () => {
  const { win, screen } = realScreen()
  const h = syncLoopOn(screen)
  h.loop.start()
  await settle()
  assert.equal(h.n.pulls, 1, '啟動先拉一次')
  win.on = false
  await h.tick()
  assert.equal(h.n.pulls, 1, '前提：看不到時不拉')
  win.on = true
  await h.tick()
  assert.equal(h.n.pulls, 2, '叫回視窗那一輪只拉一次，不是兩次')
})

test('帳號層同步：監聽正在等 shown() 時停掉，之後不再拉', async () => {
  const subs = []
  const gate = { release: null }
  const n = { pulls: 0 }
  let slow = false
  const timers = []
  const loop = createSyncLoop({
    schedule: fn => { timers.push(fn); return timers.length },
    clear: () => {},
    everyMs: 120_000,
    pull: async () => { n.pulls++ },
    shown: () => (slow ? new Promise(r => { gate.release = () => r(true) }) : Promise.resolve(false)),
    onVisible: fn => { subs.push(fn) },
  })
  loop.start()
  await settle()
  const before = n.pulls
  timers.shift()()
  await settle()
  assert.equal(n.pulls, before, '前提：看不到，漏了一輪')
  slow = true
  for (const f of subs) f()
  await settle()
  assert.ok(gate.release, '前提：監聽正卡在等 shown()')
  loop.stop()
  gate.release()
  await settle()
  assert.equal(n.pulls, before, '停掉之後不再拉')
})

test('雲端代理頁：叫回視窗的那一輪只讀一次（真的 windowScreen）', async () => {
  const { win, screen } = realScreen()
  const ticks = []
  let reads = 0
  startCloudPoll({ load: async () => { reads++ }, screen, every: fn => { ticks.push(fn); return 3 }, cancel: () => {} })
  win.on = false
  await ticks[0]()
  assert.equal(reads, 0, '前提：看不到時不讀')
  win.on = true
  await ticks[0]()
  await settle()
  assert.equal(reads, 1, '叫回視窗那一輪只讀一次，不是兩次')
})

test('雲端代理頁：開關十次後不留下可見性監聽', () => {
  const { live, screen } = realScreen()
  for (let i = 0; i < 10; i++) {
    const stop = startCloudPoll({ load: async () => {}, screen, every: () => 1, cancel: () => {} })
    stop()
  }
  assert.equal(live.size, 0)
})

test('帳號層同步：漏了一輪、停掉、重開後轉可見，不補拉', async () => {
  const { win, screen } = realScreen()
  const h = syncLoopOn(screen)
  h.loop.start()
  await settle()
  win.on = false
  await h.tick()
  const before = h.n.pulls
  h.loop.stop()
  h.loop.start()
  await settle()
  const afterRestart = h.n.pulls
  assert.equal(afterRestart, before + 1, '前提：重開時拉一次')
  win.on = true
  await screen.refresh()
  await settle()
  assert.equal(h.n.pulls, afterRestart, '停掉時漏記已清掉，轉可見不補拉')
})

test('清單頁的看得到：視窗看不到但面板視窗有綁上時算看得到，沒綁上就不算', async () => {
  globalThis.document = { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} }
  const { bindPanelWins, listVisible } = await import('../../ui/pages/list/list-screen.mjs')
  assert.equal(await listVisible(), false, '前提：沒綁面板視窗、網頁看不到')
  bindPanelWins(() => true)
  assert.equal(await listVisible(), true, '綁上後面板視窗開著算看得到')
  bindPanelWins(() => false)
  assert.equal(await listVisible(), false)
  delete globalThis.document
})
