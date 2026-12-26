import assert from 'node:assert/strict'
import test from 'node:test'
import { createCoreTimers } from '../../ui/lib/core/core-timers.mjs'
import { createPacedQuery, sinceMs } from '../../ui/lib/core/paced-query.mjs'
import { createCredentialStore, renewCredential } from '../../ui/lib/account/browser-credential.mjs'
import { createWebLogin } from '../../ui/lib/web/web-login.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createPresence } from '../../ui/lib/web/web-presence.mjs'

const HOUR = 3_600_000
const START = 100 * HOUR

test('sinceMs：往回跳超過 5 秒算很久以前；小幅校正與正常走照實算', () => {
  assert.equal(sinceMs(START, START - 8 * HOUR), Infinity)
  assert.equal(sinceMs(START, START - 3000), -3000)
  assert.equal(sinceMs(START, START + 60_000), 60_000)
  assert.equal(sinceMs(-Infinity, START), Infinity)
})

test('定時查詢：時間往回調 8 小時，下一次就查，之後照平常的間隔', async () => {
  let t = START, n = 0
  const q = createPacedQuery({ run: () => { n++ }, shownMs: 60_000, now: () => t })
  await q.tick()
  t -= 8 * HOUR
  assert.equal(await q.tick(), true)
  t += 10_000
  assert.equal(await q.tick(), false)
  t += 50_000
  assert.equal(await q.tick(), true)
  assert.equal(n, 3)
})

test('回到前景：時間往回調之後照樣補查，30 秒內不重複', async () => {
  let t = START, n = 0
  const q = createPacedQuery({ run: () => { n++ }, now: () => t })
  await q.wake()
  t -= 8 * HOUR
  await q.wake(); await q.wake()
  assert.equal(n, 2)
})

test('看不到視窗時的已讀同步：時間往回調之後照樣做', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let at = START, reads = 0
  const timers = createCoreTimers({
    refreshList: async () => {}, pullInbox: async () => {}, syncReads: async () => { reads++ }, readsDue: () => true, failing: () => false,
    screen: { visible: () => false, onFocus() {}, onVisibility() {} }, now: () => at,
  })
  const ids = timers.start(60_000, 120_000)
  const step = async () => { t.mock.timers.tick(10_000); for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)) }
  await step(); await step()
  assert.equal(reads, 1)
  at -= 8 * HOUR
  await step(); await step()
  assert.equal(reads, 2)
  ids.forEach(clearInterval)
})

test('網頁版的在線回報：時間往回調之後照樣回報', async () => {
  let t = START, sent = 0, beat
  const p = createPresence({
    backend: { ping: async () => { sent++ } }, session: { signedIn: () => true }, version: '1.0.0',
    screen: { visible: () => true, onVisibility() {} }, win: { addEventListener() {} }, setTimer: f => { beat = f; return 1 }, clearTimer() {}, now: () => t,
  })
  p.start()
  assert.equal(sent, 1)
  t -= 8 * HOUR
  beat()
  assert.equal(sent, 2)
})

const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }

function web() {
  const local = memory(), sess = memory(), timers = []
  const c = { t: START, asked: 0 }
  const now = () => c.t
  const store = createCredentialStore({ storage: local, now })
  const session = createWebSession({ storage: local })
  const fetchFn = async () => c.down ? Promise.reject(new Error('offline')) : ({ status: 200, json: async () => ({ access_token: 'AT' + ++c.asked, refresh_token: 'RT', expires_in: 3600 }) })
  const page = { session: sess, search: () => '', clean() {} }
  const login = createWebLogin({ session, store, base: 'https://relay.example.test', anon: 'a', fetchFn, page, locks: null, now, timers: { setTimeout: (f, ms) => timers.push({ f, ms }), clearTimeout() {} }, log() {} })
  createCredentialStore({ storage: local, now }).save({ access: 'AT0', refresh: 'RT', expiresAt: START + HOUR })
  return Object.assign(c, { store, session, login, timers, fetchFn, now, settle: async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)) } })
}

test('網頁版：時間往回調 8 小時，下一個請求前就換憑證；換過以後不再重換', async () => {
  const fresh = web()
  await fresh.login.boot()
  fresh.t += 600_000 - 8 * HOUR
  await fresh.login.prepare()
  assert.equal(fresh.asked, 1)
  const w = web()
  await w.login.boot()
  await w.login.prepare()
  assert.equal(w.asked, 0)
  w.t += 600_000 - 8 * HOUR
  await w.login.prepare()
  assert.equal(w.asked, 1)
  assert.equal(w.session.token(), 'AT1')
  w.t += 120_000
  await w.login.prepare()
  assert.equal(w.asked, 1)
})

test('網頁版：時間往回調之後重新整理，開頁就換憑證，不等到被登出', async () => {
  const w = web()
  w.t -= 8 * HOUR
  await w.login.boot()
  assert.equal(w.asked, 1)
  assert.equal(w.session.token(), 'AT1')
})

test('網頁版：只往回調半小時，倒數到了一樣換；別的分頁已經換過就不再換', async () => {
  const w = web()
  await w.login.boot()
  assert.equal(w.timers[0].ms, 59 * 60_000)
  w.t += 59 * 60_000 - HOUR / 2
  w.timers[0].f()
  await w.settle()
  assert.equal(w.asked, 1)
  assert.equal(w.session.token(), 'AT1')
  const out = await renewCredential({ base: '', anon: '', store: w.store, fetchFn: w.fetchFn, locks: null, now: w.now, due: 'AT0' })
  assert.deepEqual([out.access, out.renewed, w.asked], ['AT1', false, 1])
})

test('網頁版：換憑證時連不上，時間又往回調，恢復後下一個請求就再試', async () => {
  for (const back of [8 * HOUR, HOUR / 2]) {
    const w = web()
    await w.login.boot()
    w.t += 59 * 60_000 - (back < HOUR ? back : 0)
    w.down = true
    w.timers[0].f()
    await w.settle()
    if (back > HOUR) w.t -= back
    else w.t += 5_000
    w.down = false
    await w.login.prepare()
    assert.equal(w.asked, 1)
    assert.equal(w.session.token(), 'AT1')
  }
})
