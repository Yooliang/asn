import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createCoreTimers, ROSTER_HIDDEN_MS } from '../../ui/lib/core/core-timers.mjs'
import { LINK_HIDDEN_MS } from '../../ui/lib/web/web-link.mjs'
import { LIST_SLOW_MS, PACE_EVENT, PACE_SLOW } from '../../ui/lib/web/web-pace.mjs'
import { linkWorld, ME, settle, spin, until } from '../helpers/web-link-rig.mjs'
import { relayDb, resumeWorld } from '../helpers/web-resume-rig.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const BACK = { mail_ms: null, for_ms: 0, pull: true }

function page(t, tab) {
  const n = { list: 0, inbox: 0 }
  const paces = []
  const core = createCoreTimers({ refreshList: async () => { n.list += 1 }, pullInbox: async () => { n.inbox += 1 }, syncReads: async () => {}, readsDue: () => false, failing: () => false, now: () => tab.time.now() })
  void tab.host.listen(PACE_EVENT, p => { paces.push(p); core.setPace(p) })
  core.start(MIN, 2 * MIN)
  t.after(() => core.stop())
  return { tab, n, paces, slow: () => paces.at(-1)?.mail_ms > 0 }
}

async function open(t, { tabs = 1, ...options } = {}) {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const w = linkWorld(options)
  t.after(() => w.end())
  w.pages = []
  w.add = async () => { const p = page(t, w.tab()); await settle(); w.pages.push(p); return p }
  w.pass = async (ms, step = 1000) => {
    for (let left = ms; left > 0; left -= step) {
      for (const p of w.pages) await p.tab.time.pass(Math.min(step, left))
      t.mock.timers.tick(Math.min(step, left))
      await settle(2)
    }
  }
  w.during = async (p, ms) => { const from = { ...p.n }; await w.pass(ms, 5000); return { list: p.n.list - from.list, inbox: p.n.inbox - from.inbox } }
  for (let i = 0; i < tabs; i += 1) await w.add()
  if (w.sockets[0]) await w.sockets[0].accept()
  await settle()
  return w
}
const slowed = async (t, options) => {
  const w = await open(t, options)
  await w.pass(2 * MIN, 5000)
  assert.deepEqual(w.pages.map(p => p.slow()), w.pages.map(() => true))
  return w
}

test('#6216 連線健康一小時：收信 6 次，名單照每分鐘一次；旗標關著收信 30 次、沒有通知', async t => {
  const w = await slowed(t)
  await w.pass(10 * MIN, 5000)
  assert.deepEqual(await w.during(w.pages[0], HOUR), { list: 60, inbox: 6 })
  w.end()
  t.mock.timers.reset()
  const off = await open(t, { env: {} })
  await off.pass(10 * MIN, 5000)
  assert.deepEqual(await off.during(off.pages[0], HOUR), { list: 60, inbox: 30 })
  assert.deepEqual(off.pages[0].paces, [])
})

test('#6216 接上、補完漏、穩定滿 60 秒才放慢', async t => {
  const w = await open(t)
  await w.pass(MIN - 1000)
  assert.deepEqual(w.pages[0].paces, [])
  await w.pass(31_000)
  assert.deepEqual(w.pages[0].paces[0], PACE_SLOW)
})

test('#6216 補漏還沒完成不放慢，補完再算 60 秒', async t => {
  let go = () => {}
  let hold = null
  const w = await open(t, { api: async action => { if (action === 'resume') await hold; return null } })
  const [p] = w.pages
  const beat = async ms => { p.tab.time.jump(ms); w.sockets.at(-1).push({ v: 1, t: 'pong' }); await spin() }
  w.sockets[0].drop(1006)
  await p.tab.time.pass(1500)
  hold = new Promise(r => { go = r })
  t.after(() => go())
  await w.sockets[1].accept()
  await spin()
  await beat(70_000)
  assert.deepEqual(p.paces, [])
  go()
  await settle()
  await beat(50_000)
  assert.deepEqual(p.paces, [])
  await beat(20_000)
  assert.deepEqual(p.paces, [PACE_SLOW])
})

test('#6216 補漏還沒回來就斷線：晚到的回應不算接好，下一條連線補完才開始算', async t => {
  let go = () => {}
  let hold = null
  const w = await open(t, { api: async action => { if (action === 'resume') await hold; return null } })
  const [p] = w.pages
  const block = () => { hold = new Promise(r => { go = r }) }
  t.after(() => go())
  w.sockets[0].drop(1006)
  await p.tab.time.pass(1500)
  block()
  await w.sockets[1].accept()
  await spin()
  w.sockets[1].drop(1006)
  const late = go
  block()
  late()
  await settle()
  await p.tab.time.pass(5000)
  await w.sockets[2].accept()
  await spin()
  p.tab.time.jump(70_000)
  w.sockets[2].push({ v: 1, t: 'pong' })
  await spin()
  assert.deepEqual(p.paces, [])
})

const breaks = {
  '連線斷掉': w => w.sockets[0].drop(1006),
  '後台請網頁退回門鈴': w => w.sockets[0].push({ v: 1, t: 'fallback' }),
  '被另一條連線取代（通知）': w => w.sockets[0].push({ v: 1, t: 'replaced' }),
  '被另一條連線取代（關閉碼）': w => w.sockets[0].drop(4409),
  '旗標關掉': w => w.tabs[0].services.link.configure({ node: ME.id, web_link: false }),
}
for (const [name, act] of Object.entries(breaks)) {
  test(`#6216 ${name}：立刻回原節奏、補拉一次，之後照兩分鐘一次`, async t => {
    const w = await slowed(t)
    const [p] = w.pages
    const before = p.n.inbox
    act(w)
    await settle()
    assert.deepEqual(p.paces.at(-1), BACK)
    assert.equal(p.n.inbox, before + 1)
    assert.equal((await w.during(p, 10 * MIN)).inbox, 5)
  })
}

test('#6216 心跳漏回一次：連線還沒斷就先回原節奏並補拉；之後要再穩定 60 秒', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  const before = p.n.inbox
  w.pong = false
  await w.pass(MIN)
  assert.equal(w.sockets[0].closed, false)
  assert.deepEqual([p.paces.at(-1), p.n.inbox], [BACK, before + 1])
  w.pong = true
  w.sockets[0].push({ v: 1, t: 'pong' })
  await w.pass(50_000)
  assert.equal(p.slow(), false)
  await w.pass(40_000)
  assert.equal(p.slow(), true)
})

test('#6216 心跳還沒回就斷線：重連後重新算，照樣滿 60 秒就放慢，不把上一條連線沒回的算進來', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  w.pong = false
  await w.pass(30_000)
  assert.equal(w.sockets[0].sent.at(-1).t, 'ping')
  w.sockets[0].drop(1006)
  w.pong = true
  await w.pass(2000)
  await w.sockets[1].accept()
  await settle()
  await w.pass(59_000)
  assert.equal(p.slow(), false)
  await w.pass(2000)
  assert.equal(p.slow(), true)
})

test('#6216 沒拿連線的分頁只聽「要不要放慢」：多久一次與期限用自己這一版的數字，不照單全收', async t => {
  const names = new Map()
  const other = data => (data?.pace?.mail_ms ? { pace: { mail_ms: 1000, for_ms: 24 * HOUR, pull: true } } : data)
  const channel = name => {
    const c = { onmessage: null, postMessage: data => { for (const o of names.get(name)) if (o !== c) o.onmessage?.({ data: other(data) }) }, close: () => names.get(name).delete(c) }
    if (!names.has(name)) names.set(name, new Set())
    names.get(name).add(c)
    return c
  }
  const w = await slowed(t, { tabs: 2, channel })
  assert.deepEqual(w.pages.map(p => p.paces.at(-1)), [PACE_SLOW, PACE_SLOW])
})

test('#6216 沒拿連線的分頁跟著放慢；連線斷掉時一起回原節奏、各補拉一次', async t => {
  const w = await slowed(t, { tabs: 3 })
  assert.equal(w.sockets.length, 1)
  const before = w.pages.map(p => p.n.inbox)
  w.sockets[0].drop(1006)
  await until(() => w.pages.every(p => !p.slow()))
  await settle()
  assert.deepEqual(w.pages.map(p => p.paces.at(-1)), [BACK, BACK, BACK])
  assert.deepEqual(w.pages.map(p => p.n.inbox), before.map(n => n + 1))
})

test('#6216 拿連線的分頁當掉、換手：接手的與其他分頁馬上回原節奏並補拉；新連線穩定後再一起放慢', async t => {
  const w = await slowed(t, { tabs: 3 })
  const [first, second, third] = w.pages
  const before = [second.n.inbox, third.n.inbox]
  first.tab.crash()
  w.pages.shift()
  await until(() => !second.slow() && !third.slow())
  await settle()
  assert.deepEqual([second.n.inbox, third.n.inbox], before.map(n => n + 1))
  assert.equal(w.sockets.length, 2)
  await w.sockets[1].accept()
  await w.pass(50_000)
  assert.deepEqual([second.slow(), third.slow()], [false, false])
  await w.pass(50_000)
  assert.deepEqual([second.slow(), third.slow()], [true, true])
})

test('#6216 換手的通知也沒送到：期限到就自己回原節奏，不會卡在放慢', async t => {
  const names = new Map()
  let cut = false
  const channel = name => {
    const c = { onmessage: null, postMessage: data => { if (!cut) for (const o of names.get(name)) if (o !== c) o.onmessage?.({ data }) }, close: () => names.get(name).delete(c) }
    if (!names.has(name)) names.set(name, new Set())
    names.get(name).add(c)
    return c
  }
  const w = await slowed(t, { tabs: 2, channel })
  cut = true
  const got = await w.during(w.pages[1], 13 * MIN)
  assert.ok(got.inbox >= 5, `收信 ${got.inbox} 次`)
})

test('#6216 拿連線的分頁進背景滿十分鐘讓出名額：自己與別的分頁都回原節奏；只有一個分頁也一樣', async t => {
  const w = await slowed(t, { tabs: 2 })
  w.tabs[0].show(false)
  await w.pass(LINK_HIDDEN_MS, 5000)
  await until(() => w.pages.every(p => !p.slow()))
  assert.deepEqual(w.pages.map(p => p.paces.at(-1)), [BACK, BACK])
  w.end()
  t.mock.timers.reset()
  const alone = await slowed(t)
  alone.tabs[0].show(false)
  await alone.pass(LINK_HIDDEN_MS, 5000)
  assert.deepEqual([alone.tabs[0].services.link.state(), alone.pages[0].paces.at(-1)], ['waiting', BACK])
})

test('#6216 剛打開、還沒排進名額的分頁不放慢，聽滿 60 秒才跟；瀏覽器做不到排名額的一直是原節奏', async t => {
  const w = await slowed(t)
  const late = await w.add()
  await w.pass(50_000)
  assert.deepEqual(late.paces, [])
  assert.equal(w.pages[0].slow(), true)
  await w.pass(50_000)
  assert.equal(late.slow(), true)
  w.end()
  t.mock.timers.reset()
  const alone = await open(t, { locks: null })
  await alone.pass(5 * MIN, 5000)
  assert.deepEqual(alone.pages[0].paces, [])
})

test('#6216 電腦休眠醒來時鐘跳了一大段：先回原節奏並補拉，再穩定 60 秒才放慢', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  const before = p.n.inbox
  p.tab.time.jump(20 * MIN)
  w.sockets[0].push({ v: 1, t: 'pong' })
  await settle()
  assert.deepEqual([p.paces.at(-1), p.n.inbox], [BACK, before + 1])
  await w.pass(50_000)
  assert.equal(p.slow(), false)
  await w.pass(50_000)
  assert.equal(p.slow(), true)
})

test('#6216 登出：回原節奏，不補拉；沒放慢過的不多送通知', async t => {
  const w = await slowed(t)
  const [p] = w.pages
  const before = p.n.inbox
  p.tab.signOut()
  await settle()
  assert.deepEqual([p.paces.at(-1), p.n.inbox], [{ ...BACK, pull: false }, before])
  const n = p.paces.length
  p.tab.signIn()
  await settle()
  p.tab.signOut()
  await settle()
  assert.equal(p.paces.length, n)
})

test('#6216 放慢期間：連線送來的信馬上到；中間漏了一則，跳號一到就整批補回', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const db = relayDb()
  await db.say('g1', '早')
  const w = await resumeWorld(db)
  t.after(() => w.end())
  const { slow } = page(t, w.tabs[0])
  await w.tabs[0].time.pass(2 * MIN)
  assert.equal(slow(), true)
  w.sockets[0].push(db.mail('第一則'))
  await until(() => w.pages[0].texts().length === 1)
  db.mail('漏掉的')
  w.sockets[0].push(db.mail('第三則'))
  await until(() => w.pages[0].texts().length === 3)
  assert.deepEqual(w.pages[0].texts(), ['第一則', '漏掉的', '第三則'])
  assert.equal(slow(), true)
})

test('#6216 放慢的內容與穩定秒數跟電腦端同一組數字', () => {
  const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
  const rust = read('../../src-tauri/src/mailroom/poll_pace.rs')
  const secs = name => Number(new RegExp(`${name}: Duration = Duration::from_secs\\((\\d+)\\)`).exec(rust)[1])
  assert.deepEqual(PACE_SLOW, { mail_ms: secs('MAIL_SLOW') * 1000, for_ms: secs('TELL_GOOD_FOR') * 1000, pull: false })
  const steady = Number(/steady: Duration::from_secs\((\d+)\)/.exec(read('../../src-tauri/src/mailroom/link_run.rs'))[1])
  assert.equal(steady * 1000, MIN)
})

test('#8011 電腦告訴畫面名單多久一次：跟網頁、跟看不到畫面時同一個五分鐘', () => {
  const rust = fs.readFileSync(new URL('../../src-tauri/src/mailroom/poll_pace.rs', import.meta.url), 'utf8')
  const slow = Number(/const LIST_SLOW: Duration = Duration::from_secs\((\d+)\)/.exec(rust)[1]) * 1000
  assert.deepEqual([slow, ROSTER_HIDDEN_MS], [LIST_SLOW_MS, LIST_SLOW_MS])
})
