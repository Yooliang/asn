import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LINK_LATE_MS } from '../../ui/lib/web/web-link.mjs'
import { BELL_MAX_FAILURES } from '../../ui/lib/web/web-bell.mjs'
import { linkWorld, settle } from '../helpers/web-link-rig.mjs'

const LONG_CUT_MS = LINK_LATE_MS + 60_000
const run = (name, fn) => test(name, async () => {
  const w = linkWorld()
  const tab = w.tab()
  try { await settle(); await w.sockets[0].accept(); await settle(); await fn(w, tab) } finally { w.end() }
})
const cut = async (w, tab, ms) => {
  w.sockets[0].drop(1006)
  for (let at = 0; at < ms; at += 1000) { await tab.time.pass(1000); for (const s of w.open()) s.drop(1006) }
  for (let i = 0; i < BELL_MAX_FAILURES && !w.bells.at(-1).closed; i += 1) { w.bells.at(-1).drop(1006); if (i < BELL_MAX_FAILURES - 1) tab.bellRetry(); await settle() }
}

run('#6187 斷網很久、常駐連線在休息：網路一回來馬上重連，不等休息完', async (w, tab) => {
  await cut(w, tab, LONG_CUT_MS)
  assert.equal(tab.notice, 'web_link_down')
  const n = w.sockets.length
  await tab.time.pass(1000)
  assert.equal(w.sockets.length, n)
  tab.online()
  await settle()
  assert.equal(w.sockets.length, n + 1)
  await w.sockets.at(-1).accept()
  await settle()
  assert.deepEqual([tab.services.link.state(), tab.notice], ['connected', ''])
})

run('#6187 連線好好的：網路事件不重開連線', async (w, tab) => {
  const before = [w.sockets.length, w.bells.length]
  tab.online()
  await settle()
  assert.deepEqual([w.sockets.length, w.bells.length], before)
})

run('#6187 登出以後：網路回來不會自己連', async (w, tab) => {
  tab.signOut()
  await settle()
  const n = w.sockets.length
  tab.online()
  await settle()
  assert.deepEqual([w.sockets.length, w.open().length], [n, 0])
})

run('#6187 被另一處接走以後：網路回來不搶回來', async (w, tab) => {
  w.sockets[0].drop(4409)
  await settle()
  assert.equal(tab.notice, 'link_replaced')
  const n = w.sockets.length
  tab.online()
  await settle()
  assert.deepEqual([w.sockets.length, tab.notice], [n, 'link_replaced'])
})
