import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createCoreTimers } from '../../ui/lib/core/core-timers.mjs'
import { createListPace } from '../../ui/lib/core/paced-query.mjs'
import { windowScreen } from '../../ui/shells/page-screen.mjs'

const HOUR = 60 * 60_000
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)) }

function boot(t, { pushed = true, phone = true } = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  const st = { on: true, pushed, online: true, unread: false }
  const n = { list: 0, inbox: 0, reads: 0 }
  const wakes = []
  const screen = windowScreen({ visible: () => true, onFocus() {}, onVisibility: fn => wakes.push(fn) }, async () => st.on)
  const network = { online: () => st.online, onOnline: fn => { st.back = fn }, onOffline() {} }
  const listPace = createListPace({ restHidden: phone })
  const timers = createCoreTimers({
    refreshList: async () => { n.list++ }, pullInbox: async () => { n.inbox++ }, syncReads: async () => { n.reads++ }, readsDue: () => st.unread, failing: () => false,
    screen, network, listPace, mailRests: phone ? () => st.pushed : null,
  })
  const handles = timers.start(60_000, 120_000)
  t.after(() => handles.forEach(clearInterval))
  const show = async on => { st.on = on; wakes.forEach(fn => fn()); await settle() }
  const during = async ms => {
    const was = { ...n }
    for (let i = 0; i < ms / 10_000; i++) { t.mock.timers.tick(10_000); await settle() }
    return { list: n.list - was.list, inbox: n.inbox - was.inbox, ...(st.unread && { reads: n.reads - was.reads }) }
  }
  return { st, n, wakes, listPace, show, during }
}

test('#8823 手機在背景、推播註冊好了：名單和收信都不定時問；回到前景馬上各補一次，之後照原節奏', async t => {
  const h = boot(t)
  await h.during(HOUR)
  await h.show(false)
  assert.deepEqual(await h.during(3 * HOUR), { list: 0, inbox: 0 })
  h.st.unread = true
  assert.deepEqual(await h.during(HOUR), { list: 0, inbox: 0, reads: 0 }, '有未讀也不在背景同步已讀')
  h.st.unread = false
  const was = { ...h.n }
  await h.show(true)
  assert.deepEqual(h.n, { ...was, list: was.list + 1, inbox: was.inbox + 1 })
  assert.deepEqual(await h.during(HOUR), { list: 60, inbox: 30 })
})

test('#8823 手機在背景、推播沒註冊好（沒開、沒權限、服務不能用）：收信照原節奏問，不漏提醒', async t => {
  const h = boot(t, { pushed: false })
  await h.during(HOUR)
  await h.show(false)
  assert.deepEqual(await h.during(HOUR), { list: 0, inbox: 30 })
  h.st.pushed = true
  assert.deepEqual(await h.during(HOUR), { list: 0, inbox: 0 }, '背景裡註冊好了就停')
  h.st.pushed = false
  assert.ok((await h.during(HOUR)).inbox >= 30, '背景裡推播停了就接著問')
})

test('#8823 手機在背景又沒網路：不重試；網路回來馬上問一次', async t => {
  const h = boot(t)
  await h.during(HOUR)
  await h.show(false)
  h.st.online = false
  assert.deepEqual(await h.during(HOUR), { list: 0, inbox: 0 })
  h.st.online = true
  const was = h.n.inbox
  h.st.back()
  await settle()
  assert.equal(h.n.inbox, was + 1)
})

test('#8823 電腦縮到系統匣：名單五分鐘、收信兩分鐘，照舊', async t => {
  const h = boot(t, { phone: false })
  await h.during(HOUR)
  await h.show(false)
  assert.deepEqual(await h.during(HOUR), { list: 12, inbox: 30 })
})

const SLOW = { mail_ms: 600_000, list_ms: 300_000, resume_ms: 600_000, for_ms: 150_000, pull: false }
const PLAIN = { mail_ms: null, for_ms: 0, pull: false }

test('#8823 回到前景補一次，連線穩定開始放慢時名單再補一次；進背景連線收掉不補', async t => {
  const h = boot(t)
  await h.during(HOUR)
  await h.show(false)
  await h.during(HOUR)
  const was = { ...h.n }
  await h.show(true)
  h.listPace.set(SLOW)
  await settle()
  assert.deepEqual(h.n, { ...was, list: was.list + 2, inbox: was.inbox + 1 })
  await h.show(false)
  h.listPace.set(PLAIN)
  await settle()
  assert.deepEqual(h.n, { ...was, list: was.list + 2, inbox: was.inbox + 1 })
})

test('#8823 快速切來切去：最後在前景就只補一次，最後在背景就不補', async t => {
  const h = boot(t)
  await h.during(HOUR)
  await h.show(false)
  await h.during(HOUR)
  const flip = async (...turns) => {
    const was = { ...h.n }
    for (const on of turns) { h.st.on = on; h.wakes.forEach(fn => fn()) }
    await settle()
    return { list: h.n.list - was.list, inbox: h.n.inbox - was.inbox }
  }
  assert.deepEqual(await flip(true, false), { list: 0, inbox: 0 })
  assert.deepEqual(await flip(true, false, true), { list: 1, inbox: 1 })
})

test('#8823 進背景那一刻不多拉一次', async t => {
  const h = boot(t)
  await h.during(HOUR + 60_000)
  const was = { ...h.n }
  await h.show(false)
  assert.deepEqual(h.n, was)
})

test('#8823 接線：手機的名單藏起來就停；收信要推播註冊好了才停，註冊好沒有由推播那一支回答', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  assert.ok(read('pages/list/startup-prefs.mjs').includes('createListPace({ restHidden: caps.push === true })'))
  assert.ok(read('pages/list/core-roster.mjs').includes('mailRests: caps.push ? () => phoneRest.pushed() : null'))
  assert.ok(read('pages/list/list.js').includes('if (phonePush) phoneRest.pushed = phonePush.pushed'))
  assert.match(read('lib/core/core.mjs'), /createCoreTimers\(\{ screen, network, listPace, mailRests,/)
  assert.ok(read('shells/caps-android.mjs').includes('push: true'))
  for (const f of ['caps-desktop.mjs', 'caps-web.mjs']) assert.ok(read(`shells/${f}`).includes('push: false'), f)
})
