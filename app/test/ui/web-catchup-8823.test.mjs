import assert from 'node:assert/strict'
import test from 'node:test'
import { PACE_CAUGHT, PACE_EVENT, PACE_SLOW, RESUME_MS } from '../../ui/lib/web/web-pace.mjs'
import { WEB_KINDS, createMarks } from '../../ui/lib/web/web-resume.mjs'
import { BELL_EVENT } from '../../ui/lib/web/web-bell.mjs'
import { linkWorld, settle } from '../helpers/web-link-rig.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const ALL = { roster: 'r1', rooms: 'g1', launchers: 'l1', device_prefs: 'd1', chat_pins: 'c1', projects: 'p1', accounts: 'a1' }

function backendOf(state, { unsure = () => [], marks = true, fail = () => false } = {}) {
  const seen = []
  const api = (action, params) => {
    if (action !== 'resume') return null
    seen.push(params)
    if (fail()) return { status: 500, body: { error: 'internal' } }
    const base = { v: 1, mail: [], rooms: [], cursor: { v: 1, mail: null, rooms: {} }, has_more: false }
    if (!marks || params.marks === undefined) return { status: 200, body: base }
    const readable = Object.entries(state).filter(([k]) => k !== 'accounts')
    const changed = Object.fromEntries(readable.filter(([k, v]) => params.marks[k] !== v))
    const u = unsure()
    return { status: 200, body: { ...base, changed, known: readable.map(([k]) => k), pending: { launch: false, view_req: false }, ...(u.length ? { unsure: u } : {}), ...(params.presence ? { presence: { ok: true, live_seconds: 600 } } : {}) } }
  }
  return { api, seen }
}

async function open(t, options, tabs = 1) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() })
  const w = linkWorld(options)
  t.after(() => w.end())
  w.paces = []
  w.rings = []
  for (let i = 0; i < tabs; i += 1) {
    const tab = w.tab()
    const mine = []
    w.paces.push(mine)
    void tab.host.listen(PACE_EVENT, p => mine.push(p))
    void tab.host.listen(BELL_EVENT, p => w.rings.push(p))
    await settle()
  }
  await w.sockets[0].accept()
  await settle()
  w.pass = async (ms, step = 5000) => {
    for (let left = ms; left > 0; left -= step) {
      for (const tab of w.tabs) await tab.time.pass(Math.min(step, left))
      t.mock.timers.tick(Math.min(step, left))
      await settle(2)
    }
  }
  w.count = action => w.calls.filter(a => a === action).length
  return w
}

test('#8823 分辨後台認得幾樣：這一次回的 known 有網頁要的六樣而且沒有不確定才算；名字照後台', () => {
  const m = createMarks()
  assert.deepEqual(m.take({ v: 1 }), { full: false, caught: false, changed: [], pending: [] })
  const five = ['roster', 'rooms', 'launchers', 'device_prefs', 'chat_pins']
  const seven = [...five, 'projects', 'accounts']
  assert.deepEqual(m.take({ changed: { roster: 'r', rooms: 'g', launchers: 'l', device_prefs: 'd', chat_pins: 'c' }, known: five }), { full: false, caught: false, changed: ['roster', 'rooms', 'launchers', 'device_prefs', 'chat_pins'], pending: [] })
  assert.deepEqual(m.sent(), { roster: 'r', rooms: 'g', launchers: 'l', device_prefs: 'd', chat_pins: 'c' })
  const r = m.take({ changed: { projects: 'p', accounts: 'a', device_prefs: 'd2' }, known: seven, pending: { launch: true, term_req: false } })
  assert.deepEqual(r, { full: true, caught: true, changed: ['projects', 'accounts', 'device_prefs'], pending: ['launch'] })
  assert.deepEqual(m.take({ changed: {}, known: five }), { full: false, caught: false, changed: [], pending: [] }, '以前認得七樣，這次只回五樣，照這次算')
  assert.deepEqual(m.take({ changed: { chat_pins: 'c2' }, known: seven, unsure: ['roster'] }), { full: true, caught: false, changed: ['chat_pins'], pending: ['roster'] })
  assert.deepEqual(m.take({ changed: {} }), { full: false, caught: false, changed: [], pending: [] }, '沒回 known 就當不認得')
  assert.deepEqual([...WEB_KINDS].sort(), ['chat_pins', 'device_prefs', 'launchers', 'projects', 'rooms', 'roster'], '網頁讀不到帳號名單，後台也不會列，不等它')
})

test('#8823 網頁：後台認得網頁要的六樣，放慢時畫面改看十分鐘補漏；一小時補漏 6 次、在線跟著補漏報，不另外打', async t => {
  const state = { ...ALL }
  const b = backendOf(state)
  const w = await open(t, { api: b.api })
  await w.pass(2 * MIN)
  assert.deepEqual(w.paces[0].filter(p => p.mail_ms > 0).at(-1), PACE_CAUGHT)
  assert.equal(PACE_CAUGHT.resume_ms, RESUME_MS)
  assert.deepEqual(w.paces[0].filter(p => p.changed), [{ changed: [...WEB_KINDS] }], '改看補漏的那一刻，各樣重抓一次當底')
  await w.pass(10 * MIN)
  const from = { resume: w.count('resume'), presence: w.count('asn_presence') }
  await w.pass(HOUR)
  assert.equal(w.count('resume') - from.resume, 6)
  assert.equal(w.count('asn_presence') - from.presence, 0, '在線回報跟著補漏，不另外打')
  const last = b.seen.at(-1)
  assert.deepEqual(Object.keys(last.marks).sort(), Object.keys(ALL).filter(k => k !== 'accounts').sort())
  assert.equal(last.presence.next_within, 600)
  assert.equal(last.cursor.mail, null)
})

test('#8823 網頁：別台改了名單，下一次補漏叫兩個分頁都重抓名單一次；每分鐘那則放慢通知不帶', async t => {
  const state = { ...ALL }
  const w = await open(t, { api: backendOf(state).api }, 2)
  await w.pass(2 * MIN + RESUME_MS)
  for (const p of w.paces) p.length = 0
  state.roster = 'r2'
  state.chat_pins = 'c2'
  await w.pass(RESUME_MS)
  for (const p of w.paces) {
    const news = p.filter(x => x.changed)
    assert.deepEqual(news, [{ changed: ['roster', 'chat_pins'] }])
    assert.ok(p.filter(x => x.mail_ms > 0).every(x => x.changed === undefined))
  }
  await w.pass(RESUME_MS)
  assert.deepEqual(w.paces.map(p => p.filter(x => x.changed).length), [1, 1], '沒再變就不再叫')
})

test('#8823 網頁：後台只認得五樣（還沒補專案、帳號名單）或回不確定，畫面照原節奏問、不帶十分鐘補漏', async t => {
  const five = { roster: 'r1', rooms: 'g1', launchers: 'l1', device_prefs: 'd1', chat_pins: 'c1' }
  const w = await open(t, { api: backendOf(five).api })
  await w.pass(2 * MIN)
  assert.deepEqual(w.paces[0].at(-1), PACE_SLOW)
  const before = w.count('resume')
  await w.pass(HOUR)
  assert.equal(w.count('resume'), before, '認不全就不定時補漏')
  assert.ok(w.count('asn_presence') >= 6, '在線照自己報')
  w.end()
  t.mock.timers.reset()
  let unsure = []
  const w2 = await open(t, { api: backendOf({ ...ALL }, { unsure: () => unsure }).api })
  await w2.pass(2 * MIN + RESUME_MS)
  assert.deepEqual(w2.paces[0].filter(p => p.mail_ms > 0).at(-1), PACE_CAUGHT)
  unsure = ['launchers']
  await w2.pass(RESUME_MS)
  assert.deepEqual(w2.paces[0].filter(p => p.mail_ms > 0).at(-1), PACE_SLOW, '這次有不確定，就回原節奏')
  unsure = []
  await w2.pass(RESUME_MS)
  assert.deepEqual(w2.paces[0].filter(p => p.mail_ms > 0).at(-1), PACE_CAUGHT)
  assert.deepEqual(w2.paces[0].filter(p => p.changed).at(-1), { changed: [...WEB_KINDS] }, '回到補漏時再各重抓一次')
})

test('#8823 網頁：舊後台不認得版本，照原本放慢，不定時補漏', async t => {
  const w = await open(t, { api: backendOf({ ...ALL }, { marks: false }).api })
  await w.pass(2 * MIN)
  assert.deepEqual(w.paces[0].at(-1), PACE_SLOW)
  const before = w.count('resume')
  await w.pass(HOUR)
  assert.equal(w.count('resume'), before)
})

test('#8823 網頁：跟著放慢的分頁接手連線，第一次補漏失敗，就不叫畫面改看補漏', async t => {
  let fail = false
  const w = await open(t, { api: backendOf({ ...ALL }, { fail: () => fail }).api }, 2)
  await w.pass(2 * MIN)
  assert.deepEqual(w.paces[1].filter(p => p.mail_ms > 0).at(-1), PACE_CAUGHT, '跟著的分頁也看補漏')
  fail = true
  w.tabs[0].crash()
  await settle()
  const s = w.open().at(-1)
  await s.accept()
  await settle()
  await w.pass(3 * MIN)
  assert.equal(w.paces[1].filter(p => p.mail_ms > 0).at(-1)?.resume_ms, undefined, '沒補成就不帶十分鐘補漏')
})

test('#8823 網頁：十分鐘補漏失敗，原文寫進 log、畫面馬上回原節奏；好了再接住', async t => {
  let fail = false
  const w = await open(t, { api: backendOf({ ...ALL }, { fail: () => fail }).api })
  await w.pass(2 * MIN)
  assert.deepEqual(w.paces[0].filter(p => p.mail_ms > 0).at(-1), PACE_CAUGHT)
  fail = true
  await w.pass(RESUME_MS + MIN)
  assert.ok(w.logs.some(l => l.includes('常駐連線補漏失敗')), w.logs.join('\n'))
  assert.deepEqual(w.paces[0].filter(p => p.mail_ms > 0).at(-1), PACE_SLOW, '補漏失敗就不帶十分鐘補漏')
  fail = false
  await w.pass(RESUME_MS + MIN)
  assert.deepEqual(w.paces[0].filter(p => p.mail_ms > 0).at(-1), PACE_CAUGHT, '補漏好了再接住')
})

test('#8823 網頁：連線一接上的第一次補漏就失敗，原文寫進 log，畫面照原節奏，不看補漏', async t => {
  const w = await open(t, { api: backendOf({ ...ALL }, { fail: () => true }).api })
  await w.pass(2 * MIN)
  assert.ok(w.logs.some(l => l.includes('常駐連線補漏失敗')), w.logs.join('\n'))
  assert.ok(w.paces[0].length > 0, '畫面有收到節奏')
  assert.ok(w.paces[0].every(p => p.resume_ms === undefined), '沒補成就不看補漏')
  assert.ok(w.rings.some(p => p?.kind === null), `補漏沒補成，叫畫面照原本的方式全部拉一次：${JSON.stringify(w.rings)}`)
})

test('#8918 網頁：補漏接住後連線斷了，畫面馬上不看補漏；斷著的時候不補漏', async t => {
  const b = backendOf({ ...ALL })
  const w = await open(t, { api: b.api })
  await w.pass(2 * MIN)
  assert.deepEqual(w.paces[0].filter(p => p.mail_ms > 0).at(-1), PACE_CAUGHT, '前提：接住了')
  const from = w.paces[0].length
  w.sockets[0].drop(1006)
  for (const s of w.sockets) s.accept = async () => { s.drop(1006); return 503 }
  await settle()
  assert.ok(w.paces[0].at(-1)?.resume_ms === undefined, `斷線那一刻就不看補漏：${JSON.stringify(w.paces[0].at(-1))}`)
  const before = w.count('resume')
  await w.pass(30 * MIN)
  assert.equal(w.count('resume'), before, '斷著的時候不補漏')
  assert.ok(w.paces[0].slice(from).every(p => p.resume_ms === undefined), `斷著的時候一直不看補漏：${JSON.stringify(w.paces[0].slice(from))}`)
})

test('#8823 雲端代理用同一份節奏：不傳 freshKinds、不叫 caught，放慢時照舊十分鐘收信，不會跟著網頁變兩小時', async () => {
  const { createLinkPace, PACE_SLOW: SLOW } = await import('../../ui/lib/link/link-line.mjs')
  assert.equal(SLOW.mail_ms, 10 * MIN)
  let now = 0
  const shown = []
  const told = []
  const pace = createLinkPace({ steadyMs: MIN, now: () => now, show: p => shown.push(p), tell: p => told.push(p) })
  const pong = () => { pace.sent({ t: 'ping' }); pace.heard({ t: 'pong' }) }
  pace.ready()
  for (let i = 0; i < 6; i += 1) { now += 30_000; pong() }
  assert.deepEqual(shown.at(-1), SLOW, '放慢時是十分鐘')
  assert.ok([...shown, ...told].every(p => p.resume_ms === undefined && p.changed === undefined), '沒有補漏就不帶兩小時、不叫重抓')
  now += HOUR
  for (let i = 0; i < 4; i += 1) { now += 30_000; pong() }
  assert.ok(shown.filter(p => p.mail_ms !== undefined).every(p => p.mail_ms === null || p.mail_ms === 10 * MIN), JSON.stringify(shown))
})
