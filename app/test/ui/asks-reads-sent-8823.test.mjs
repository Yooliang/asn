import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { POLL_MS } from '../../ui/lib/notice/perm-ask.mjs'
import { createAskSession } from '../../ui/lib/notice/ask-session.mjs'
import { pageScreen } from '../../ui/shells/page-screen.mjs'
import { useNarrowAsks } from '../../ui/pages/list/use-narrow-asks.mjs'
import { POLL_MS as SECRET_POLL_MS } from '../../ui/lib/notice/secret-ask.mjs'
import { POLL_MS as TERM_POLL_MS } from '../../ui/lib/term/term-ask.mjs'
import { createCoreTimers } from '../../ui/lib/core/core-timers.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { startForegroundReread } from '../../ui/lib/core/foreground-reread.mjs'
import { READ_VISIBLE_POLL_MS } from '../../ui/lib/chat/read-sync.mjs'
import { collectPollIds, pollEveryMs } from '../../ui/lib/chat/sent-status.mjs'
import { statusEvery } from '../../ui/lib/core/core.mjs'
import { NEWS_KINDS, bellJobs, createRoomBellGate } from '../../ui/lib/rooms/bell-rooms.mjs'
import { RESUME_FLOOR_MS, createListPace } from '../../ui/lib/core/paced-query.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const RESUME = { mail_ms: 10 * MIN, for_ms: 3 * HOUR, pull: false, resume_ms: 10 * MIN, list_ms: 5 * MIN }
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

test('#8823 權限框：補漏說有權限框在等就馬上問，別的待辦不問；30 秒那條定時照舊', async t => {
  const pace = createListPace()
  const listed = permSession(t, pace)
  await flush()
  const from = listed()
  pace.set(RESUME)
  pace.set({ pending: ['perm_req'] })
  await flush()
  assert.equal(listed() - from, 1, '補漏說有在等，不等 30 秒')
  pace.set({ pending: ['secret_req'], changed: ['rooms'] })
  await flush()
  assert.equal(listed() - from, 1, '別的待辦不問權限框')
  for (let i = 0; i < 2; i++) { t.mock.timers.tick(POLL_MS); await flush() }
  assert.equal(listed() - from, 3, '定時那條不動')
})

test('#8823 接線：電腦的權限框、手機的密碼與終端請求都拿到放慢訊號', () => {
  const list = read('pages/list/list.js'), desk = read('pages/list/use-desk-ask.mjs'), ask = read('lib/notice/desk-ask.mjs')
  assert.match(list, /useDeskAsk\(\{[^\n]*quiet: askQuiet, pace: listPace \}\)/)
  assert.match(list, /onVisible: fn => listScreen\.onVisibility\(fn\), pace: listPace,\n    \}\)\)/)
  assert.equal(desk.match(/openPage, quiet, pace,\n  \}\)/g)?.length, 2, '看著的那位、名單上那幾列兩份都接')
  assert.match(ask, /blocked: \(\) => screen\.covered\(\) \|\| !!pane\(\)\?\.termBar\?\.on,\n    pace,\n  \}\)/)
})

function narrowAsks(pace, now) {
  const V = globalThis.Vue
  const timers = []
  const n = { secret: 0, term: 0 }
  const ctl = { down: false }
  const nav = V.reactive({ sheet: '' })
  const askApi = {
    secretPending: async () => { n.secret++; if (ctl.down) throw new Error('HTTP 503'); return { requests: [] } },
    secretReply: async () => ({}),
    termReqList: async () => { n.term++; if (ctl.down) throw new Error('HTTP 503'); return { requests: [] } },
    termReqDecide: async () => ({}),
  }
  const asks = useNarrowAsks({
    reactive: V.reactive, enabled: () => true, drawerEnabled: () => false, askApi, accountAuth: { supported: () => false }, verifyApi: {},
    openLink: async () => {}, notify: () => {}, readClipboard: async () => '', signedIn: () => true, visible: () => true, deviceName: () => '',
    bellTaps: [], onAuthorized() {}, sheetNav: { nav, push: () => true, gate: { busy: () => false, whenSettled: async () => {} } },
    setIntervalFn: (fn, ms) => timers.push({ fn, ms }), pace, now,
  })
  return { n, ctl, nav, asks, tick: async () => { for (const x of timers) x.fn(); await flush() }, timers }
}

test('#8823 密碼請求、終端請求：補漏模式只留兩小時保底，補漏說哪一樣在等才問那一樣；框開著照舊每 30 秒確認；期限到了回原節奏', async () => {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  try {
    let t = 0
    const pace = createListPace({ now: () => t })
    const a = narrowAsks(pace, () => t)
    assert.deepEqual(a.timers.map(x => x.ms), [SECRET_POLL_MS, TERM_POLL_MS])
    await a.tick()
    assert.deepEqual(a.n, { secret: 1, term: 1 }, '沒放慢照舊')
    pace.set(RESUME)
    t += SECRET_POLL_MS; await a.tick()
    t += SECRET_POLL_MS; await a.tick()
    assert.deepEqual(a.n, { secret: 1, term: 1 }, '補漏模式定時不問')
    pace.set({ pending: ['secret_req'] })
    await flush()
    assert.deepEqual(a.n, { secret: 2, term: 1 })
    pace.set({ pending: ['term_req'] })
    await flush()
    assert.deepEqual(a.n, { secret: 2, term: 2 })
    a.asks.sec.cur = { id: 's1' }
    let open = { ...a.n }
    t += SECRET_POLL_MS; await a.tick()
    assert.ok(a.n.secret > open.secret, '密碼框開著，照舊確認還在不在')
    a.asks.sec.cur = null
    await flush()
    a.asks.tq.cur = { id: 't1' }
    open = { ...a.n }
    t += 1000; await a.tick()
    assert.ok(a.n.term > open.term, '終端請求框開著，照舊確認還在不在')
    a.asks.tq.cur = null
    await flush()
    const base = { ...a.n }
    const since = () => ({ secret: a.n.secret - base.secret, term: a.n.term - base.term })
    t += SECRET_POLL_MS; await a.tick()
    assert.deepEqual(since(), { secret: 0, term: 0 })
    t = 3 * SECRET_POLL_MS + 1000 + RESUME_FLOOR_MS; await a.tick()
    assert.deepEqual(since(), { secret: 1, term: 1 }, '從上次問起算兩小時保底')
    t += SECRET_POLL_MS; await a.tick()
    assert.deepEqual(since(), { secret: 1, term: 1 })
    t = RESUME.for_ms + 1; await a.tick()
    assert.deepEqual(since(), { secret: 2, term: 2 }, '期限到了回每 30 秒')
  } finally { probe.unmount() }
})

test('#8885 門鈴斷著：補漏正常也照舊每 30 秒問密碼與終端請求；接回來才只留保底，斷線那段不等兩小時', async () => {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  try {
    let t = 0
    const pace = createListPace({ now: () => t })
    const a = narrowAsks(pace, () => t)
    const { list_ms: _, ...onePath } = RESUME
    const rounds = async n => { const was = { ...a.n }; for (let i = 0; i < n; i++) { t += SECRET_POLL_MS; await a.tick() } return [a.n.secret - was.secret, a.n.term - was.term] }
    await a.tick()
    pace.set(onePath)
    assert.deepEqual([pace.resuming(), pace.waiting()], [true, false], '補漏正常、門鈴沒通')
    assert.deepEqual(await rounds(4), [4, 4], '跟沒放慢時一樣')
    pace.set(RESUME)
    assert.equal(pace.waiting(), true)
    assert.deepEqual(await rounds(4), [0, 0], '兩條都通才等通知')
    pace.set(onePath)
    assert.deepEqual(await rounds(1), [1, 1], '門鈴一斷，下一輪就問')
    pace.set({ mail_ms: 10 * MIN, for_ms: 3 * HOUR, pull: false, list_ms: 5 * MIN })
    assert.equal(pace.waiting(), false, '門鈴通、補漏沒接上也不等')
    pace.set(RESUME)
    t += RESUME.for_ms + 1
    assert.equal(pace.waiting(), false, '期限到了就不算')
  } finally { probe.unmount() }
})

test('#8823 密碼、終端請求被叫醒那一下沒問到（連不上、開著別的抽屜）：記著還欠一次，照 30 秒再問，問到才算', async () => {
  const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
  const info = console.info
  console.info = () => {}
  try {
    let t = 0
    const pace = createListPace({ now: () => t })
    const a = narrowAsks(pace, () => t)
    await a.tick()
    pace.set(RESUME)
    a.ctl.down = true
    pace.set({ pending: ['secret_req'] })
    await flush()
    assert.equal(a.n.secret, 2, '叫醒那一下問了，但連不上')
    t += SECRET_POLL_MS; await a.tick()
    assert.equal(a.n.secret, 3, '還欠著，30 秒後再問')
    a.ctl.down = false
    t += SECRET_POLL_MS; await a.tick()
    assert.equal(a.n.secret, 4, '問到了')
    t += SECRET_POLL_MS; await a.tick()
    assert.equal(a.n.secret, 4, '問到之後回到只留保底')
    a.nav.sheet = 'other'
    pace.set({ pending: ['term_req'] })
    await flush()
    assert.equal(a.n.term, 1, '開著別的抽屜，叫醒那一下沒問')
    a.nav.sheet = ''
    t += TERM_POLL_MS; await a.tick()
    assert.equal(a.n.term, 2, '抽屜關了，下一輪補問')
    t += TERM_POLL_MS; await a.tick()
    assert.equal(a.n.term, 2)
  } finally { console.info = info; probe.unmount() }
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

test('#8823 有一則未讀一直沒點開：補漏模式下名單計時不再每分鐘順便拉一次已讀，只留兩小時保底', t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let now = 0, synced = 0
  const pace = createListPace({ now: () => now })
  const timers = createCoreTimers({ refreshList: async () => false, pullInbox: async () => {}, syncReads: async () => { synced++ }, readsDue: () => true, failing: () => false, listPace: pace, now: () => now, rosterMs: MIN, pollMs: 2 * MIN })
  const ids = timers.start(MIN, 2 * MIN)
  t.after(() => { for (const id of ids) clearInterval(id); timers.stop() })
  const pass = async ms => { for (let left = ms; left > 0; left -= 10_000) { now += 10_000; t.mock.timers.tick(10_000); for (let i = 0; i < 4; i++) await Promise.resolve() } }
  pace.set({ mail_ms: 10 * MIN, for_ms: 3 * HOUR, pull: false, list_ms: 10 * MIN })
  return (async () => {
    await pass(10 * MIN)
    const slowOnly = synced
    assert.ok(slowOnly >= 9, `只放慢名單：照舊每分鐘（${slowOnly}）`)
    pace.set(RESUME)
    const from = synced
    await pass(HOUR)
    assert.ok(synced - from <= 1, `補漏模式一小時最多一次（${synced - from}）`)
  })()
})

test('#8823 寄出狀態：整個核心在補漏模式下，寄出兩小時、對方還沒讀的那則，定時不再每三分鐘查；收到信那一次照查', async () => {
  let now = 10 * 24 * HOUR
  const pace = createListPace({ now: () => now })
  const calls = []
  const transport = { sentStatus: async ids => { calls.push([...ids]); return [] }, list: async () => ({ members: [] }), inbox: async () => [], ack: async () => ({}) }
  const core = new AsnCore({ transport, store: { load: async () => null, save: async () => {} }, selfNode: 'T', windowName: 'me', now: () => now, isActive: () => true, statusPollMs: 1e9, pollMs: 1e9, rosterMs: 1e9, localMs: 0, listPace: pace })
  core.logs.set('f', [{ k: 'me', id: 'a', t: now - 2 * HOUR }])
  await core.refreshSentStatus('poll')
  assert.equal(calls.length, 1)
  pace.set(RESUME)
  for (let i = 0; i < 10; i++) { now += 3 * MIN; await core.refreshSentStatus('poll') }
  assert.equal(calls.length, 1, '補漏模式半小時一次都沒查')
  now += 15_000
  await core.refreshSentStatus('bell')
  assert.equal(calls.length, 2, '收到信那一次照原本間隔查')
  const plain = new AsnCore({ transport, store: { load: async () => null, save: async () => {} }, selfNode: 'T', windowName: 'me', now: () => now, isActive: () => true, statusPollMs: 1e9, pollMs: 1e9, rosterMs: 1e9, localMs: 0 })
  plain.logs.set('f', [{ k: 'me', id: 'b', t: now - 2 * HOUR }])
  await plain.refreshSentStatus('poll'); now += 3 * MIN; await plain.refreshSentStatus('poll')
  assert.equal(calls.length, 4, '沒有放慢訊號照舊三分鐘一次')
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

test('#8823 常駐連線說哪一樣變了：只重抓那一樣，不再整批重抓', () => {
  assert.deepEqual(bellJobs({ kind: 'launchers' }), { mail: false, roster: false, rest: false, changed: ['launchers'] })
  assert.deepEqual(bellJobs({ kind: 'device_prefs', rev: 3 }), { mail: false, roster: false, rest: false, changed: ['device_prefs'] })
  assert.deepEqual(bellJobs({ kind: 'chat_pins', rev: 3 }), { mail: false, roster: false, rest: false, changed: ['chat_pins'] })
  assert.deepEqual(bellJobs({ kind: 'room_seen', room: 'g1', read_seq: 4 }), { mail: false, roster: false, rest: false, changed: [] })
  assert.deepEqual(bellJobs({ kind: 'toString' }), { mail: true, roster: true, rest: true, changed: [] }, '不認得的照舊全做')
  assert.deepEqual(Object.keys(NEWS_KINDS), ['launchers', 'device_prefs', 'chat_pins', 'remote_update'])
  let pulled = 0
  const gate = createRoomBellGate({ refresh: () => { pulled++ } })
  for (const kind of ['launchers', 'device_prefs', 'chat_pins', 'remote_update']) gate.ring({ kind })
  assert.equal(pulled, 0)
  gate.ring({ kind: 'room_seen', room: 'g1', read_seq: 4 })
  assert.equal(pulled, 1, '別台讀過群組走群組門鈴那條，背景群組的卡片也跟著更新')
  const chat = read('pages/list/chat-open.mjs')
  assert.match(chat, /roomBells\.ring\(p\); if \(j\.changed\.length\) listPace\.set\(\{ changed: j\.changed \}\);/)
})
