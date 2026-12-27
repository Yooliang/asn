import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSyncLoop, SYNC_SLOW_MS } from '../../ui/lib/core/sync-loop.mjs'
import { createDeskHands } from '../../ui/lib/notice/desk-hands.mjs'
import { createReportAsk } from '../../ui/lib/account/ask-report.mjs'
import { createReportPrefetch } from '../../ui/lib/mobile/mobile-acct.mjs'
import { nextReport, reportsDue } from '../../ui/lib/core/report-reload.mjs'
import { shouldRefreshOnBell } from '../../ui/lib/launch/launcher-poll.mjs'
import { shouldRetryReport } from '../../ui/lib/device/device-state.mjs'
import { createSinceFlow } from '../../ui/lib/usage/usage-since.mjs'
import { createRoomBellGate } from '../../ui/lib/rooms/bell-rooms.mjs'
import { createSiteReleases } from '../../ui/lib/web/web-site.mjs'

const HOUR = 3_600_000, T0 = Date.parse('2026-12-27T10:00:00Z')
const clock = () => { let t = T0; return { now: () => t, pass: ms => { t += ms }, back: () => { t -= HOUR } } }
const beat = () => new Promise(r => setImmediate(r))

test('#8470 時鐘往回一小時：設備順序、釘選、專案的同步照原本的間隔繼續問', async () => {
  const c = clock()
  let asked = 0, due = null
  const loop = createSyncLoop({ schedule: f => { due = f; return 1 }, clear: () => {}, everyMs: 60_000, paceMs: () => SYNC_SLOW_MS, now: c.now, pull: async () => { asked += 1 } })
  loop.start()
  c.pass(60_000); due(); await beat()
  assert.equal(asked, 1, '放慢時一分鐘還不到')
  c.back(); due(); await beat()
  assert.equal(asked, 2)
  c.pass(60_000); due(); await beat()
  assert.equal(asked, 2, '之後照新的時間算，不會一直問')
})

test('#8470 時鐘往回一小時：切回視窗時，放慢的同步照樣補問', async () => {
  const c = clock()
  let asked = 0, visible = null
  const loop = createSyncLoop({ schedule: () => 1, clear: () => {}, everyMs: 60_000, paceMs: () => SYNC_SLOW_MS, now: c.now, pull: async () => { asked += 1 }, shown: async () => true, onVisible: f => { visible = f } })
  loop.start()
  await visible()
  assert.equal(asked, 1, '剛問過不補')
  c.back()
  await visible()
  assert.equal(asked, 2)
})

test('#8470 時鐘往回一小時：別台夥伴又舉手，這台照樣去問', async () => {
  const c = clock()
  let asked = 0
  const hand = n => ({ id: `W/${n}`, node: 'W', partnerId: 'p_' + String(n).repeat(20), status: 'busy', awaiting: true })
  const rows = [hand(1)]
  const hands = createDeskHands({ friends: () => rows, viewing: () => null, selfNode: () => 'T', signedIn: () => true, screen: { visible: () => true }, local: { offer: async () => null }, remote: { permReqList: async () => { asked += 1; return { requests: [] } } }, mark: () => {}, now: c.now })
  await hands.tick()
  assert.equal(asked, 1)
  c.back()
  rows.push(hand(2))
  await hands.tick()
  assert.equal(asked, 2)
})

test('#8470 時鐘往回一小時：看設備時請對方重報、手機預讀回報、讀失敗的重讀都照常', async () => {
  const c = clock()
  let asks = 0, reads = 0
  const report = { reportedAt: '' }
  const ask = createReportAsk({ ask: async () => { asks += 1; return { asked: false, reported_at: 'a' } }, reload: async () => {}, read: () => ({ ...report }), now: c.now, sleep: async () => {} })
  await ask.start('W')
  report.reportedAt = 'b'
  await ask.start('W')
  assert.equal(asks, 1, '30 秒內不重問')
  c.back()
  await ask.start('W')
  assert.equal(asks, 2)
  const run = createReportPrefetch({ read: async () => { reads += 1; return {} }, now: c.now, log: () => {} })
  await run(['W'], () => {})
  await run(['W'], () => {})
  c.back()
  await run(['W'], () => {})
  assert.equal(reads, 2)
  assert.equal(shouldRetryReport({ read: true, failedAt: T0 }, T0 - HOUR), true)
  assert.deepEqual(reportsDue({ nodes: ['W'], reports: { W: { readAt: T0, reportedAt: new Date(T0).toISOString(), asnOnline: true } }, now: T0 - HOUR }), ['W'])
  const twice = nextReport({ failCount: 1, countedAt: T0 }, { error: '連不上' }, T0 - HOUR)
  assert.deepEqual([twice.failCount, twice.countedAt], [2, T0 - HOUR])
  assert.equal(nextReport({ failCount: 1, countedAt: T0 }, { error: '連不上' }, T0 + 60_000).failCount, 1, '五分鐘內不重複計次')
  assert.deepEqual([T0 - HOUR, T0 + 1000, T0 + HOUR].map(t => shouldRefreshOnBell(T0, t)), [true, false, true])
})

test('#8470 確認「重新起算」的當下時鐘往回：再按一次照樣送出；連點兩下照樣擋', async () => {
  const c = clock()
  let sent = 0
  const flow = createSinceFlow({ now: c.now, setTimer: () => 1, clearTimer: () => {} })
  const press = () => flow.press('p1', async () => { sent += 1; return { ok: true } })
  await press(); await press()
  assert.equal(sent, 0)
  c.back()
  await press()
  assert.equal(sent, 1)
})

test('#8470 群組重讀卡住、時鐘又往回：門鈴響了照樣重讀', () => {
  const c = clock()
  let pulls = 0
  const gate = createRoomBellGate({ refresh: () => { pulls += 1; return new Promise(() => {}) }, now: c.now })
  gate.ring({ kind: 'room' })
  gate.ring({ kind: 'room' })
  assert.equal(pulls, 1)
  c.back()
  gate.ring({ kind: 'room' })
  assert.equal(pulls, 2)
})

test('#8470 時鐘往回：網頁版的版本紀錄會重讀', async () => {
  const c = clock()
  let asked = 0
  const load = createSiteReleases({ base: 'https://x.test', anon: 'k', now: c.now, log: () => {}, fetchFn: async () => { asked += 1; return { ok: true, json: async () => [] } } })
  await load(); await load()
  assert.equal(asked, 1)
  c.back()
  await load()
  assert.equal(asked, 2)
})

const THROTTLE = /(?:\bnow(?:\(\))?|Date\.now\(\)|\bt) - [\w.?[\]]+ < [^\n]*\) (?:return\b|\{[^\n]*\breturn\b)/
const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? (e.name === 'vendor' ? [] : files(path.join(dir, e.name))) : /\.m?js$/.test(e.name) ? [path.join(dir, e.name)] : [])

test('#8470 守門：「還沒隔夠久就先不做」一律用 sinceMs 算，不直接拿兩個時間相減', () => {
  assert.match('if (Date.now() - askedAt < GAP) return', THROTTLE)
  assert.match('if (running !== null && now() - running.at < STUCK) { again = true; return }', THROTTLE)
  assert.doesNotMatch('if (sinceMs(askedAt, now()) < GAP) return', THROTTLE)
  const root = fileURLToPath(new URL('../../ui/', import.meta.url))
  const hits = files(root).flatMap(f => fs.readFileSync(f, 'utf8').split('\n').flatMap((l, i) => THROTTLE.test(l) ? [`${path.relative(root, f)}:${i + 1} ${l.trim().slice(0, 120)}`] : []))
  assert.deepEqual(hits, [], '時鐘往回撥時相減是負的，會一直卡著；改用 app/ui/lib/core/paced-query.mjs 的 sinceMs')
})
