import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { POLL_MS } from '../../ui/lib/notice/perm-ask.mjs'
import { createAskSession } from '../../ui/lib/notice/ask-session.mjs'
import { pageScreen } from '../../ui/shells/page-screen.mjs'
import { useNarrowAsks } from '../../ui/pages/list/use-narrow-asks.mjs'
import { POLL_MS as SECRET_POLL_MS } from '../../ui/lib/notice/secret-ask.mjs'
import { startForegroundReread } from '../../ui/lib/core/foreground-reread.mjs'
import { READ_VISIBLE_POLL_MS } from '../../ui/lib/chat/read-sync.mjs'
import { collectPollIds, pollEveryMs } from '../../ui/lib/chat/sent-status.mjs'
import { statusEvery } from '../../ui/lib/core/core.mjs'
import { NEWS_KINDS, bellJobs, createRoomBellGate } from '../../ui/lib/rooms/bell-rooms.mjs'
import { RESUME_FLOOR_MS, createListPace } from '../../ui/lib/core/paced-query.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const RESUME = { mail_ms: 10 * MIN, for_ms: 3 * HOUR, pull: false, resume_ms: 10 * MIN }
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function permSession(t, pace) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let listed = 0
  const api = { permReqList: async () => { listed++; return { requests: [], recent: [] } }, permReqDecide: async () => {} }
  const offs = []
  const screen = {
    visible: pageScreen.visible,
    onVisibility: fn => { pageScreen.onVisibility(fn); offs.push(() => document.removeEventListener('visibilitychange', fn)) },
    onBlur: fn => { pageScreen.onBlur(fn); offs.push(() => window.removeEventListener('blur', fn)) },
  }
  const friend = { id: 'f1', nick: '小乙', node: 'w', status: 'online' }
  const m = mountComponent({ setup() { createAskSession({ api, chat: () => null, friends: () => [friend], deviceName: () => '', signedIn: () => true, screen, say: () => {}, pace }); return () => null } })
  t.after(() => { offs.forEach(off => off()); m.unmount() })
  return () => listed
}

test('#8823 權限框：補漏模式不再每 30 秒問，補漏說有權限框在等才問；沒有補漏照舊每 30 秒', async t => {
  const pace = createListPace()
  const listed = permSession(t, pace)
  await flush()
  const from = listed()
  pace.set(RESUME)
  for (let i = 0; i < 4; i++) { t.mock.timers.tick(POLL_MS); await flush() }
  assert.equal(listed() - from, 0, '補漏模式兩分鐘一次都沒問')
  pace.set({ pending: ['perm_req'] })
  await flush()
  assert.equal(listed() - from, 1, '補漏說有在等，問一次')
  pace.set({ pending: ['secret_req'], changed: ['rooms'] })
  await flush()
  assert.equal(listed() - from, 1, '別的待辦不問權限框')
})

test('#8823 接線：電腦的權限框、手機的密碼與終端請求都拿到放慢訊號', () => {
  const list = read('pages/list/list.js'), desk = read('pages/list/use-desk-ask.mjs'), ask = read('lib/notice/desk-ask.mjs')
  assert.match(list, /useDeskAsk\(\{[^\n]*quiet: askQuiet, pace: listPace \}\)/)
  assert.match(list, /onVisible: fn => listScreen\.onVisibility\(fn\), pace: listPace,\n    \}\)\)/)
  assert.equal(desk.match(/openPage, quiet, pace,\n  \}\)/g)?.length, 2, '看著的那位、名單上那幾列兩份都接')
  assert.match(ask, /blocked: \(\) => screen\.covered\(\) \|\| !!pane\(\)\?\.termBar\?\.on,\n    pace,\n  \}\)/)
})

test('#8823 權限框：沒有放慢訊號時照舊每 30 秒問', async t => {
  const listed = permSession(t, createListPace())
  await flush()
  const from = listed()
  for (let i = 0; i < 4; i++) { t.mock.timers.tick(POLL_MS); await flush() }
  assert.equal(listed() - from, 4)
})

function narrowAsks(pace) {
  const V = globalThis.Vue
  const timers = []
  const n = { secret: 0, term: 0 }
  const askApi = {
    secretPending: async () => { n.secret++; return { requests: [] } },
    secretReply: async () => ({}),
    termReqList: async () => { n.term++; return { requests: [] } },
    termReqDecide: async () => ({}),
  }
  useNarrowAsks({
    reactive: V.reactive, enabled: () => true, drawerEnabled: () => false, askApi, accountAuth: { supported: () => false }, verifyApi: {},
    openLink: async () => {}, notify: () => {}, readClipboard: async () => '', signedIn: () => true, visible: () => true, deviceName: () => '',
    bellTaps: [], onAuthorized() {}, sheetNav: { nav: V.reactive({ sheet: '' }), push: () => true, gate: { busy: () => false, whenSettled: async () => {} } },
    setIntervalFn: (fn, ms) => timers.push({ fn, ms }), pace,
  })
  return { n, tick: async () => { for (const x of timers) x.fn(); await flush() }, timers }
}

test('#8823 密碼請求、終端請求：補漏模式不再定時問，補漏說哪一樣在等才問那一樣', async () => {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  try {
    const pace = createListPace()
    const a = narrowAsks(pace)
    assert.deepEqual(a.timers.map(x => x.ms).sort(), [SECRET_POLL_MS, SECRET_POLL_MS].sort())
    await a.tick()
    assert.deepEqual(a.n, { secret: 1, term: 1 }, '沒放慢照舊')
    pace.set(RESUME)
    await a.tick(); await a.tick()
    assert.deepEqual(a.n, { secret: 1, term: 1 }, '補漏模式定時不問')
    pace.set({ pending: ['secret_req'] })
    await flush()
    assert.deepEqual(a.n, { secret: 2, term: 1 })
    pace.set({ pending: ['term_req'] })
    await flush()
    assert.deepEqual(a.n, { secret: 2, term: 2 })
  } finally { probe.unmount() }
})

test('#8823 手機的已讀：補漏模式不再每 15 秒問；沒有補漏照舊', () => {
  let resuming = false, synced = 0
  const every = []
  const screen = { visible: () => true, onVisibility: () => {}, onFocus: () => {} }
  startForegroundReread({ screen, relogin: { onForeground: () => {} }, releases: {}, loadReleases: async () => {}, syncReads: () => { synced++ }, readPoll: true, resuming: () => resuming, every: (fn, ms) => every.push({ fn, ms }) })
  const reads = every.find(x => x.ms === READ_VISIBLE_POLL_MS)
  reads.fn()
  assert.equal(synced, 1)
  resuming = true
  reads.fn(); reads.fn()
  assert.equal(synced, 1)
  const roster = read('pages/list/core-roster.mjs')
  assert.match(roster, /readPoll: isPhone, resuming: \(\) => listPace\.resuming\(\) \}\)\nlistPace\.onChanged\('reads', \(\) => void core\.syncReads\(\)\)/)
})

test('#8823 寄出狀態：補漏模式定時查時，寄出超過一小時的只留兩小時保底；收到信、剛寄、補漏照原本的間隔', () => {
  const pace = createListPace()
  assert.equal(statusEvery(2 * HOUR, pace), pollEveryMs(2 * HOUR))
  pace.set(RESUME)
  assert.equal(statusEvery(5 * MIN, pace), 15_000, '剛寄出一小時內照舊 15 秒')
  assert.equal(statusEvery(2 * HOUR, pace), RESUME_FLOOR_MS)
  assert.equal(statusEvery(2 * 24 * HOUR, pace), RESUME_FLOOR_MS)
  assert.equal(statusEvery(2 * HOUR, null), pollEveryMs(2 * HOUR))
  const now = 10 * 24 * HOUR
  const sent = { id: 'a', k: 'me', t: now - 2 * HOUR }
  const logs = new Map([['f', [sent]]])
  const polled = new Map([['a', now - 10 * MIN]])
  assert.deepEqual(collectPollIds(logs, now, polled), ['a'], '沒放慢：三分鐘一次，該查了')
  assert.deepEqual(collectPollIds(logs, now, polled, age => statusEvery(age, pace)), [], '補漏模式的定時查不查')
  const core = read('lib/core/core.mjs')
  assert.match(core, /collectPollIds\(this\.logs, this\.now\(\), why === 'force' \? new Map\(\) : this\.#polledAt, why === 'poll' \? age => statusEvery\(age, this\.listPace\) : pollEveryMs\)/)
})

test('#8823 常駐連線說哪一樣變了：只重抓那一樣，不再整批重抓；群組那一格不另外拉', () => {
  assert.deepEqual(bellJobs({ kind: 'launchers' }), { mail: false, roster: false, rest: false, changed: ['launchers'] })
  assert.deepEqual(bellJobs({ kind: 'device_prefs', rev: 3 }), { mail: false, roster: false, rest: false, changed: ['device_prefs'] })
  assert.deepEqual(bellJobs({ kind: 'chat_pins', rev: 3 }), { mail: false, roster: false, rest: false, changed: ['chat_pins'] })
  assert.deepEqual(bellJobs({ kind: 'room_seen', room: 'g1', read_seq: 4 }), { mail: false, roster: false, rest: false, changed: ['rooms', 'reads'] })
  assert.deepEqual(bellJobs({ kind: 'toString' }), { mail: true, roster: true, rest: true, changed: [] }, '不認得的照舊全做')
  assert.deepEqual(Object.keys(NEWS_KINDS), ['launchers', 'device_prefs', 'chat_pins', 'room_seen'])
  let pulled = 0
  const gate = createRoomBellGate({ refresh: () => { pulled++ } })
  for (const kind of Object.keys(NEWS_KINDS)) gate.ring({ kind })
  assert.equal(pulled, 0)
  const chat = read('pages/list/chat-open.mjs')
  assert.match(chat, /roomBells\.ring\(p\); if \(j\.changed\.length\) listPace\.set\(\{ changed: j\.changed \}\);/)
})
