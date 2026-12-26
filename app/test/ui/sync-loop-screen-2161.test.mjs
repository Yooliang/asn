import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createSyncLoop } from '../../ui/lib/core/sync-loop.mjs'

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }

function boot(extra = {}) {
  const timers = []
  const subs = []
  const screen = { on: true }
  const n = { pulls: 0 }
  const loop = createSyncLoop({
    schedule: fn => { timers.push(fn); return timers.length },
    clear: () => {},
    everyMs: 120_000,
    pull: async () => { n.pulls++ },
    ...extra(screen, subs),
  })
  const fire = async () => { for (const f of subs) f(); await settle() }
  const tick = async () => { timers.shift()(); await settle() }
  return { loop, screen, n, fire, tick }
}

const withScreen = (screen, subs) => ({ shown: async () => screen.on, onVisible: fn => { subs.push(fn) } })

test('帳號層同步：畫面看不到時不拉，轉可見補拉一次', async () => {
  const h = boot(withScreen)
  h.loop.start()
  await settle()
  assert.equal(h.n.pulls, 1, '啟動時先拉一次')
  await h.tick()
  assert.equal(h.n.pulls, 2, '看得到：定時照拉')
  h.screen.on = false
  await h.tick(); await h.tick()
  assert.equal(h.n.pulls, 2, '看不到：兩輪都不拉')
  h.screen.on = true
  await h.fire()
  assert.equal(h.n.pulls, 3, '轉可見：補拉一次')
  await h.fire()
  assert.equal(h.n.pulls, 3, '沒有漏掉的輪次不再補')
  h.loop.stop()
})

test('帳號層同步：停止之後不補拉', async () => {
  const h = boot(withScreen)
  h.loop.start()
  await settle()
  h.screen.on = false
  await h.tick()
  h.loop.stop()
  h.screen.on = true
  await h.fire()
  assert.equal(h.n.pulls, 1)
})

test('帳號層同步：沒給畫面時照舊每輪都拉', async () => {
  const h = boot(() => ({}))
  h.loop.start()
  await settle()
  await h.tick(); await h.tick()
  assert.equal(h.n.pulls, 3)
  h.loop.stop()
})

test('設備順序同步有交進畫面', () => {
  assert.match(read('pages/list/startup-prefs.mjs'), /createDeviceSync\(\{[^\n]*shown: listVisible, onVisible: listScreen\.onVisibility \}\)/)
  assert.match(read('lib/device/device-sync.mjs'), /createSyncLoop\(\{ schedule, clear, everyMs, paceMs, now, pull, shown, onVisible \}\)/)
})

test('對話釘選同步有交進畫面', () => {
  assert.match(read('pages/list/startup-prefs.mjs'), /createPinsSync\(\{[^\n]*shown: listVisible, onVisible: listScreen\.onVisibility \}\)/)
  assert.match(read('lib/chat/pins-sync.mjs'), /createMergeSync\(\{ \.\.\.o, kind: PINS/)
  assert.match(read('lib/core/merge-sync.mjs'), /createSyncLoop\(\{ schedule, clear, everyMs, paceMs, now, pull: run, shown, onVisible \}\)/)
})

test('專案同步有交進畫面，與釘選同一套', () => {
  assert.match(read('pages/list/startup-prefs.mjs'), /createProjectsSync\(\{[^\n]*shown: listVisible, onVisible: listScreen\.onVisibility \}\)/)
  assert.match(read('lib/roster/projects-sync.mjs'), /createMergeSync\(\{ \.\.\.o, kind, api: wired/)
})

test('清單頁的畫面只在 list-screen.mjs 定義一份，launch-state 沿用同一個', () => {
  assert.match(read('pages/list/list-screen.mjs'), /export const listScreen = windowScreen\(pageScreen, windowApi\.mainVisible\)/)
  assert.match(read('pages/list/launch-state.mjs'), /import \{ bindPanelWins, listScreen \} from '\.\/list-screen\.mjs'/)
  assert.doesNotMatch(read('pages/list/launch-state.mjs'), /windowScreen\(/)
})

test('帳號層同步的「看得到」也算分開模式開著的面板視窗，與清單頁的 listSeen 同一個判斷', () => {
  const screen = read('pages/list/list-screen.mjs')
  assert.match(screen, /export const bindPanelWins = fn => \{ panelCount = fn \}/)
  assert.match(screen, /return listScreen\.visible\(\) \|\| panelCount\(\)/)
  assert.match(read('pages/list/launch-state.mjs'), /bindPanelWins\(\(\) => sess\.panelWins\.length > 0\)/)
  assert.match(read('pages/list/startup-prefs.mjs'), /shown: listVisible/)
})
