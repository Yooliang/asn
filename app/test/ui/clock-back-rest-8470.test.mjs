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
import { createRemoteUpdateFlow } from '../../ui/lib/update/remote-update-flow.mjs'
import { ACTIVE_POLL_MS, IDLE_POLL_MS, nextPollMs } from '../../ui/lib/update/remote-update.mjs'
import { createDeskAskApi } from '../../ui/lib/notice/desk-ask-api.mjs'
import { nextActivity } from '../../ui/lib/roster/activity.mjs'
import { createWebPace, PACE_SLOW } from '../../ui/lib/web/web-pace.mjs'
import { fakes, mine } from '../helpers/desk-ask-rig.mjs'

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

test('#8470 時鐘往回：別台更新的狀態照樣再問一次，也不會一直用 15 秒問', async () => {
  const c = clock()
  let asked = 0
  const flow = createRemoteUpdateFlow({ mine: { value: {} }, errs: {}, api: { remoteStatus: async () => { asked += 1; return { nodes: [] } } }, errorText: String, isHidden: () => false, now: c.now })
  await flow.owns('w'); await flow.owns('w')
  assert.equal(asked, 1)
  c.back()
  await flow.owns('w')
  assert.equal(asked, 2)
  assert.deepEqual([T0 + 1000, T0 - HOUR].map(now => nextPollMs({}, { requestedAt: T0, now })), [ACTIVE_POLL_MS, IDLE_POLL_MS])
})

test('#8470 時鐘往回：這台的框收掉後不會一直留著；離線的夥伴照樣變成離線', async () => {
  const c = clock(), f = fakes()
  const api = createDeskAskApi({ friend: () => mine, selfNode: () => 'me', local: f.local, remote: f.remote, now: c.now })
  assert.equal((await api.permReqList()).requests.length, 1)
  f.world.offer = null
  assert.equal((await api.permReqList()).requests.length, 1, '重畫的空檔先留著')
  c.back()
  assert.equal((await api.permReqList()).requests.length, 0)
  const off = now => nextActivity({ level: 'active', offSince: T0 }, { status: 'offline', lastAt: T0 }, now).level
  assert.deepEqual([off(T0 + 1000), off(T0 - HOUR)], ['active', 'offline'])
})

test('#8470 時鐘往回：常駐連線的心跳中斷照樣回到正常收信', () => {
  const c = clock(), shown = []
  const pace = createWebPace({ steadyMs: 60_000, now: c.now, show: p => shown.push(p.mail_ms), tell: () => {} })
  const pong = () => { pace.sent({ t: 'ping' }); pace.heard({ t: 'pong' }) }
  pace.ready()
  c.pass(60_000); pong()
  assert.deepEqual(shown, [PACE_SLOW.mail_ms])
  c.back(); pong()
  assert.deepEqual(shown, [PACE_SLOW.mail_ms, null])
})

const DIFFS = [/(?:\bnow\(\)|\bnow|\bt|\bage|\bago)\)? - (?![A-Z\d])[^;]*?[^=]\s[<>]=?\s/, /\s[<>]=?\s\(?(?:[\w.]+\.)?(?:now\(\)|now|t) - (?![A-Z\d])/]
const compares = l => DIFFS.some(re => re.test(l))
const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? (e.name === 'vendor' ? [] : files(path.join(dir, e.name))) : /\.m?js$/.test(e.name) ? [path.join(dir, e.name)] : [])

test('#8470 守門認得的寫法：同一行、反過來比、存成變數、右邊有括號都算；sinceMs 不算', () => {
  for (const l of ['if (Date.now() - askedAt < GAP) return', 'if (running !== null && now() - running.at < STUCK) { again = true; return }', 'const inGap = t - lastAt < gapMs', 'return now - failedAt >= retryMs',
    'const waiting = () => now() - at < paceMs(everyMs) - EARLY_MS', 'if (now() - (asked.get(node) ?? -Infinity) >= ASK_AGAIN_MS) {', 'if (now() - this.#at < GAP) continue', 'if (GAP > now() - askedAt) return']) assert.ok(compares(l), l)
  for (const l of ['if (sinceMs(askedAt, now()) < GAP) return', 'return sinceMs(failedAt, now) >= retryMs', 'const left = until - now()']) assert.ok(!compares(l), l)
})

test('#8470 守門：拿現在減以前的時間來比，一律用 sinceMs；留著直接相減的，每一處都要寫明為什麼', () => {
  const root = fileURLToPath(new URL('../../ui/', import.meta.url))
  const hits = {}
  for (const f of files(root)) for (const l of fs.readFileSync(f, 'utf8').split('\n')) if (compares(l)) (hits[path.relative(root, f).split(path.sep).join('/')] ??= []).push(l.trim().slice(0, 140))
  const kept = {}
  for (const [why, list] of Object.entries(JSON.parse(fs.readFileSync(fileURLToPath(new URL('../golden/clock-diff-kept.json', import.meta.url)), 'utf8')))) for (const [f, n] of Object.entries(list)) kept[f] = { n: (kept[f]?.n ?? 0) + n, why }
  const more = Object.entries(hits).filter(([f, l]) => l.length > (kept[f]?.n ?? 0)), gone = Object.entries(kept).filter(([f, k]) => k.n > (hits[f]?.length ?? 0)).map(([f]) => f)
  assert.deepEqual(more, [], '時鐘往回撥時相減是負的，會一直卡著；改用 app/ui/lib/core/paced-query.mjs 的 sinceMs。真的該留的，加進 app/test/golden/clock-diff-kept.json 對應的原因底下')
  assert.deepEqual(gone, [], '這幾個檔少了一處，把 app/test/golden/clock-diff-kept.json 的數字一起改小')
})
