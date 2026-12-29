import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createCoreTimers } from '../../ui/lib/core/core-timers.mjs'
import { createListPace } from '../../ui/lib/core/paced-query.mjs'

const HOUR = 60 * 60_000
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)) }

function boot(t, { pushed = true, phone = true } = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  const st = { on: true, pushed, online: true }
  const n = { list: 0, inbox: 0 }
  const wakes = []
  const screen = { visible: () => st.on, onFocus() {}, onVisibility: fn => wakes.push(fn) }
  const network = { online: () => st.online, onOnline: fn => { st.back = fn }, onOffline() {} }
  const timers = createCoreTimers({
    refreshList: async () => { n.list++ }, pullInbox: async () => { n.inbox++ }, syncReads: async () => {}, readsDue: () => false, failing: () => false,
    screen, network, listPace: createListPace({ restHidden: phone }), mailRests: phone ? () => st.pushed : null,
  })
  const handles = timers.start(60_000, 120_000)
  t.after(() => handles.forEach(clearInterval))
  const show = async on => { st.on = on; wakes.forEach(fn => fn()); await settle() }
  const during = async ms => {
    const was = { ...n }
    for (let i = 0; i < ms / 10_000; i++) { t.mock.timers.tick(10_000); await settle() }
    return { list: n.list - was.list, inbox: n.inbox - was.inbox }
  }
  return { st, n, show, during }
}

test('#8823 手機在背景、推播註冊好了：名單和收信都不定時問；回到前景馬上各補一次，之後照原節奏', async t => {
  const h = boot(t)
  await h.during(HOUR)
  await h.show(false)
  assert.deepEqual(await h.during(3 * HOUR), { list: 0, inbox: 0 })
  const was = { ...h.n }
  await h.show(true)
  assert.deepEqual(h.n, { list: was.list + 1, inbox: was.inbox + 1 })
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

test('#8823 接線：只有會推播的手機停；推播註冊好沒有，由推播那一支回答', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  assert.ok(read('pages/list/startup-prefs.mjs').includes('createListPace({ restHidden: caps.push === true })'))
  assert.ok(read('pages/list/core-roster.mjs').includes('mailRests: caps.push ? () => phoneRest.pushed() : null'))
  assert.ok(read('pages/list/list.js').includes('if (phonePush) phoneRest.pushed = phonePush.pushed'))
  assert.match(read('lib/core/core.mjs'), /createCoreTimers\(\{ screen, network, listPace, mailRests,/)
  assert.ok(read('shells/caps-android.mjs').includes('push: true'))
  for (const f of ['caps-desktop.mjs', 'caps-web.mjs']) assert.ok(read(`shells/${f}`).includes('push: false'), f)
})
