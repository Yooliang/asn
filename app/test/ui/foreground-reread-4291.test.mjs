import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { READ_VISIBLE_POLL_MS } from '../../ui/lib/chat/read-sync.mjs'
import { RELEASES_MAX_AGE_MS, releasesStale, rereadReleases, retryDelayMs } from '../../ui/lib/update/releases.mjs'
import { WAKE_GAP_MS } from '../../ui/lib/core/paced-query.mjs'
import { startForegroundReread } from '../../ui/lib/core/foreground-reread.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { createReleasesLoader } = await import('../../ui/lib/update/releases.mjs')
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const MIN = 60_000
const T0 = Date.parse('2026-12-16T09:00:00+08:00')
const SITE_ROWS = [
  { version: '0.3.32', date: '2026-12-15', lines: ['清單頁手機的更新頁接回「到 Play 商店更新」鈕'], platforms: ['官網', 'Play'] },
  { version: '0.3.31', date: '2026-12-14', lines: ['窄版名單補下拉重整與補往來'], platforms: ['官網'] },
]
const tick = () => new Promise(r => setImmediate(r))
const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const fakeScreen = () => {
  const vis = [], focus = []
  const s = {
    shown: true,
    visible: () => s.shown,
    onVisibility: fn => { vis.push(fn) },
    onFocus: fn => { focus.push(fn) },
    go: shown => { s.shown = shown; for (const fn of vis) fn() },
  }
  return s
}

const rig = ({ rel, readPoll = true, loadResult = 'ok' } = {}) => {
  const clock = { t: T0 }
  const screen = fakeScreen()
  const calls = { relogin: 0, load: 0, sync: 0 }
  const intervals = [], timers = []
  const releases = rel
  const loadReleases = async () => {
    calls.load++
    if (loadResult === 'ok') Object.assign(releases, { phase: 'ok', loadedAt: clock.t, failedAt: 0, failCount: 0 })
    else Object.assign(releases, { phase: 'error', failedAt: clock.t, failCount: (releases.failCount || 0) + 1 })
  }
  const got = startForegroundReread({
    screen, releases, loadReleases, readPoll,
    relogin: { onForeground: async () => { calls.relogin++ } },
    syncReads: async () => { calls.sync++ },
    every: (fn, ms) => { intervals.push({ fn, ms }) },
    timers: { setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length }, clearTimer: () => {} },
    now: () => clock.t,
  })
  return { clock, screen, calls, intervals, timers, releases, got }
}

test('#4291 第 15 項 回前景重查登入提醒條：回來就查一次，30 秒內來回切換不重打', async () => {
  const r = rig({ rel: { phase: 'ok', entries: [], loadedAt: T0, failedAt: 0, failCount: 0 } })
  r.screen.go(false)
  r.screen.go(true)
  await tick()
  assert.equal(r.calls.relogin, 1, '回前景要重查登入狀態')
  r.clock.t += 5_000
  r.screen.go(false)
  r.screen.go(true)
  await tick()
  assert.equal(r.calls.relogin, 1, '30 秒內再回前景不再查')
  r.clock.t += WAKE_GAP_MS
  r.screen.go(false)
  r.screen.go(true)
  await tick()
  assert.equal(r.calls.relogin, 2, '隔夠久再回前景要再查')
})

test('#4291 第 15 項 回前景重讀版本紀錄：過期才讀，沒過期不打', async () => {
  const fresh = rig({ rel: { phase: 'ok', entries: [], loadedAt: T0 - 10 * MIN, failedAt: 0, failCount: 0 } })
  fresh.screen.go(false)
  fresh.screen.go(true)
  await tick()
  assert.equal(fresh.calls.load, 0, '10 分鐘前讀的還沒過期，回前景不重讀')
  const stale = rig({ rel: { phase: 'ok', entries: [], loadedAt: T0 - RELEASES_MAX_AGE_MS, failedAt: 0, failCount: 0 } })
  stale.screen.go(false)
  stale.screen.go(true)
  await tick()
  assert.equal(stale.calls.load, 1, '過期了，回前景要重讀')
})

test('#4291 第 15 項 版本紀錄讀失敗：回前景重讀失敗後照退避排下一次，在背景不試', async () => {
  const r = rig({ rel: { phase: 'error', entries: [], loadedAt: 0, failedAt: T0 - 5 * MIN, failCount: 1 }, loadResult: 'error' })
  r.screen.go(false)
  r.screen.go(true)
  await tick()
  assert.equal(r.calls.load, 1)
  assert.equal(r.timers.at(-1)?.ms, retryDelayMs(2), '第二次失敗照退避表排下一次')
  r.screen.go(false)
  r.timers.at(-1).fn()
  await tick()
  assert.equal(r.calls.load, 1, '在背景時到點也不讀')
})

test('#4291 第 15 項 版本紀錄讀失敗排好的重試：進背景就撤掉計時，回前景再照退避排回來', async () => {
  const r = rig({ rel: { phase: 'error', entries: [], loadedAt: 0, failedAt: T0 - 5 * MIN, failCount: 1 }, loadResult: 'error' })
  r.screen.go(false)
  r.screen.go(true)
  await tick()
  assert.equal(r.got.releasesRefresher.pending(), true, '讀失敗後要排下一次重試')
  r.screen.go(false)
  assert.equal(r.got.releasesRefresher.pending(), false, '進背景要撤掉重試計時')
  const scheduled = r.timers.length
  r.clock.t += 5_000
  r.screen.go(true)
  await tick()
  assert.equal(r.calls.load, 1, '剛失敗過，回前景不連著再讀')
  assert.equal(r.got.releasesRefresher.pending(), true, '回前景照退避排回重試')
  assert.equal(r.timers.length, scheduled + 1)
  assert.equal(r.timers.at(-1).ms, retryDelayMs(2))
})

test('#4291 第 15 項 手機看得到時每 15 秒取回別台的已讀，看不到不打；電腦不開這支計時器', async () => {
  const phone = rig({ rel: { phase: 'idle', entries: [] } })
  assert.equal(phone.intervals.length, 1)
  assert.equal(phone.intervals[0].ms, READ_VISIBLE_POLL_MS)
  assert.equal(READ_VISIBLE_POLL_MS, 15_000)
  phone.intervals[0].fn()
  await tick()
  assert.equal(phone.calls.sync, 1, '看得到時要取回已讀')
  phone.screen.go(false)
  phone.intervals[0].fn()
  await tick()
  assert.equal(phone.calls.sync, 1, '看不到時不取')
  const desk = rig({ rel: { phase: 'idle', entries: [] }, readPoll: false })
  assert.equal(desk.intervals.length, 0)
})

test('#4291 第 15 項 版本紀錄的安靜重讀：讀不到留著上一次的、不閃讀取中，並記下時間給過期判斷', async () => {
  let fail = false, reads = 0
  const site = async () => { reads++; if (fail) throw new Error('site_releases: timeout'); return SITE_ROWS }
  const { releases, reload } = createReleasesLoader(site, () => false, () => T0)
  await reload()
  assert.equal(releases.phase, 'ok')
  assert.equal(releases.loadedAt, T0, '啟動讀成功要記時間，回前景才不會每次重讀')
  assert.equal(releasesStale(releases, T0 + 10 * MIN), false)
  fail = true
  const p = rereadReleases(releases, site, () => T0)
  assert.equal(releases.phase, 'ok', '已有資料的重讀不閃成讀取中')
  await p
  assert.equal(reads, 2)
  assert.equal(releases.phase, 'ok', '讀不到時留著上一次的版本紀錄')
  assert.deepEqual(releases.entries.map(e => e.version), ['0.3.32', '0.3.31'])
  assert.equal(releases.failCount, 1)
  assert.equal(releases.failedAt, T0)
})

test('#4291 第 15 項 版本紀錄的重試鈕：讀不到照實說，失敗次數累計給退避用', async () => {
  const { releases, reload } = createReleasesLoader(async () => { throw new Error('site_releases: 503') }, () => false, () => T0)
  await reload(true)
  await reload(true)
  assert.equal(releases.phase, 'error')
  assert.deepEqual(releases.entries, [])
  assert.equal(releases.failCount, 2)
})

test('#4291 第 15 項 接線：清單頁在核心建好後接一次，示範截圖不接，手機才開每 15 秒的已讀；6 小時重讀走讀取器的安靜重讀', () => {
  const roster = read('pages/list/core-roster.mjs')
  assert.match(roster, /if \(!info\.shot\) startForegroundReread\(\{ screen: pageScreen, relogin: reloginWatch, releases, loadReleases: refreshReleases, syncReads: \(\) => core\.syncReads\(\), readPoll: isPhone, resuming: \(\) => listPace\.resuming\(\) \}\)/)
  assert.ok(roster.indexOf('startForegroundReread({') > roster.indexOf('export const core = new AsnCore('), '核心建好之後才接')
  assert.equal(roster.match(/startForegroundReread\(/g).length, 1)
  const prefs = read('pages/list/startup-prefs.mjs')
  assert.match(prefs, /export const refreshReleases = \(\) => rereadReleases\(releases, f => siteApi\.siteReleases\(f\)\)/)
  assert.doesNotMatch(prefs, /const refreshReleases = async/, '安靜重讀只走共用的一份')
})
