import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IDLE_CHECK_MS, WEB_USED_KEY, createIdleWatch } from '../../ui/lib/web/web-idle-watch.mjs'
import { LOCK_NOTICE, LOCK_WAIT_MS, NOTICE_KEY, createWebLogin } from '../../ui/lib/web/web-login.mjs'
import { createCredentialStore, CREDENTIAL_KEY } from '../../ui/lib/account/browser-credential.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'

const HOUR = 3_600_000
const box = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) } }
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)) }

function open({ storage = box(), clock = { t: 1e12 }, minutes = 240, signedIn = true, answer = async () => new Response('{}'), others = [] } = {}) {
  const heard = {}, asked = [], sess = box(), waits = []
  const w = { storage, clock, minutes, reloads: 0, covered: 0, cleared: 0, asked, sess }
  const now = () => clock.t
  const store = createCredentialStore({ storage, now })
  if (signedIn) store.save({ access: 'a.b.c', refresh: 'r', expiresAt: clock.t + 1000 * HOUR })
  const session = createWebSession({ storage })
  const timers = { setTimeout: (fn, ms) => { waits.push({ fn, ms }); return waits.length }, clearTimeout: () => {}, setInterval: (fn, ms) => { assert.equal(ms, IDLE_CHECK_MS); w.tick = fn } }
  const win = { addEventListener: (e, fn) => { (heard[e] ??= []).push(fn) } }
  const idle = createIdleWatch({ session, storage, now, timers, win, log: () => {} })
  let login = null
  const backend = createBackend({ base: 'https://x.test', session, log: () => {}, fetchFn: async url => { asked.push(new URL(url).searchParams.get('action')); return answer(url) }, prepare: async action => { await idle.check(); await login.prepare(action) }, onSignedOut: () => login.expireFromBackend() })
  login = createWebLogin({ session, store, base: 'https://x.test', anon: 'k', page: { session: sess, search: () => '', reload: () => { w.reloads++ }, cover: () => { w.covered++ } }, backend, idle, locks: null, now, timers, log: () => {}, onLogout: () => { w.cleared++ } })
  idle.start({ readMinutes: async () => { if (w.minutes instanceof Error) throw w.minutes; return w.minutes }, lock: login.lock })
  const fire = (e, ev = {}) => { for (const fn of heard[e] ?? []) fn(ev) }
  return Object.assign(w, {
    session, backend, login, idle, fire, boot: async () => { await login.boot(); await settle() },
    pass: async ms => { clock.t += ms; w.tick(); await settle() },
    late: () => waits.filter(x => x.ms === LOCK_WAIT_MS).forEach(x => x.fn()),
    locked: () => !session.signedIn() && storage.getItem(CREDENTIAL_KEY) === null && w.reloads === 1 && sess.getItem(NOTICE_KEY) === LOCK_NOTICE,
  })
}

test('#7852 開著沒人碰：滿設定的時間就鎖住，憑證清掉、整頁重開；還沒滿不鎖', async () => {
  const w = open(); await w.boot()
  await w.pass(4 * HOUR - 1000); assert.equal(w.session.signedIn(), true)
  await w.pass(1000); assert.ok(w.locked())
  assert.deepEqual(w.asked, ['web_lock', 'web_logout'])
})

test('#7852 點、打字、捲動都算有人用；滿了以後才碰，就鎖住，不會重算', async () => {
  for (const e of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    const w = open(); await w.boot()
    await w.pass(3 * HOUR); w.fire(e); await w.pass(3 * HOUR); assert.equal(w.session.signedIn(), true, e)
    w.clock.t += 2 * HOUR; w.fire(e); await settle(); assert.ok(w.locked(), e)
  }
})

test('#7852 鎖住後重新整理、再開一個分頁、關掉隔天再開：都停在登入，不放行', async () => {
  const w = open(); await w.boot(); await w.pass(5 * HOUR)
  const again = open({ storage: w.storage, clock: w.clock, signedIn: false }); await again.boot()
  assert.equal(again.session.signedIn(), false)
  assert.equal(again.login.status().reason, LOCK_NOTICE)
  const closed = open(); await closed.boot(); closed.clock.t += 9 * HOUR
  const next = open({ storage: closed.storage, clock: closed.clock, signedIn: false }); await next.boot()
  assert.equal(next.session.signedIn(), false)
  assert.equal(next.login.status().reason, LOCK_NOTICE)
  assert.equal(closed.storage.getItem(CREDENTIAL_KEY), null)
})

test('#7852 兩個分頁：一個有人用，另一個不鎖；一個鎖了，另一個馬上跟著鎖', async () => {
  const a = open(); await a.boot()
  const b = open({ storage: a.storage, clock: a.clock }); await b.boot()
  await a.pass(3 * HOUR); a.fire('keydown'); await b.pass(3 * HOUR); assert.equal(b.session.signedIn(), true)
  await a.pass(HOUR); assert.ok(a.locked())
  b.fire('storage', { key: WEB_USED_KEY }); await settle(); assert.ok(b.locked())
})

test('#7852 電腦睡醒：切回來或要問後台之前先鎖，不會先收到新訊息', async () => {
  for (const wake of ['visibilitychange', 'focus', 'pageshow']) {
    const w = open(); await w.boot(); w.clock.t += 6 * HOUR
    w.fire(wake); await settle(); assert.ok(w.locked(), wake)
  }
  const w = open(); await w.boot(); w.clock.t += 6 * HOUR
  await assert.rejects(w.backend.call('mail_pull'), { code: 'auth:signed_out' })
  assert.ok(w.locked()); assert.deepEqual(w.asked, ['web_lock', 'web_logout'])
})

test('#7852 後台連不上、一直不回，也照樣鎖', async () => {
  const off = open({ answer: async () => { throw new Error('offline') } }); await off.boot(); await off.pass(4 * HOUR); assert.ok(off.locked())
  const hang = open({ answer: () => new Promise(() => {}) }); await hang.boot(); await hang.pass(4 * HOUR)
  hang.late(); await settle(); hang.late(); await settle(); assert.ok(hang.locked())
})

test('#7852 後台回得慢：時間一到先遮住畫面，等的時候什麼都送不出去', async () => {
  const w = open({ answer: () => new Promise(() => {}) }); await w.boot(); w.clock.t += 5 * HOUR
  w.fire('pointerdown'); await settle()
  assert.equal(w.covered, 1); assert.equal(w.reloads, 0)
  await assert.rejects(w.backend.call('send', { body: {} }), { code: 'auth:signed_out' })
  await assert.rejects(w.backend.call('room_read'), { code: 'auth:signed_out' })
  assert.deepEqual(w.asked, ['web_lock'])
  w.late(); await settle(); w.late(); await settle(); assert.ok(w.locked())
})

test('#7852 鎖的途中別的分頁先清掉登入：照樣停在「已鎖住」，不會變成「已登出」', async () => {
  const w = open({ answer: () => new Promise(() => {}) }); await w.boot(); w.clock.t += 5 * HOUR
  w.fire('pointerdown'); await settle()
  w.storage.removeItem(CREDENTIAL_KEY); w.login.storageChanged({ key: CREDENTIAL_KEY, newValue: null })
  assert.equal(w.login.status().reason, ''); assert.equal(w.reloads, 0)
  w.late(); await settle(); assert.ok(w.locked()); assert.equal(w.login.status().reason, LOCK_NOTICE)
})

test('#7852 沒有上次使用的紀錄時，看憑證上次用到什麼時候：太久就鎖，不久就放行', async () => {
  const at = async hours => { const w = open(); await w.boot(); w.storage.removeItem(WEB_USED_KEY); w.clock.t += hours * HOUR; const next = open({ storage: w.storage, clock: w.clock, signedIn: false }); await next.boot(); return next }
  const old = await at(5); assert.equal(old.session.signedIn(), false); assert.equal(old.login.status().reason, LOCK_NOTICE)
  const fresh = await at(1); assert.equal(fresh.session.signedIn(), true)
})

test('#7852 時間照你選的；改了一小時內跟上；讀不到就照上次的', async () => {
  const w = open({ minutes: 60 }); await w.boot(); await w.pass(HOUR); assert.ok(w.locked())
  const long = open({ minutes: 1440 }); await long.boot(); await long.pass(5 * HOUR); assert.equal(long.session.signedIn(), true)
  long.minutes = new Error('off'); await long.pass(18 * HOUR); assert.equal(long.session.signedIn(), true)
  await long.pass(HOUR); assert.ok(long.locked())
})

test('#7852 重新登入後從頭算；自己按登出不寫「已鎖住」', async () => {
  const w = open(); await w.boot(); await w.pass(4 * HOUR)
  w.idle.begin(); assert.equal(w.idle.over(), false)
  const out = open(); await out.boot(); await out.login.logout()
  assert.equal(out.login.status().reason, ''); assert.equal(out.reloads, 0)
  const later = open({ storage: out.storage, clock: out.clock, signedIn: false }); later.clock.t += 9 * HOUR; await later.boot()
  assert.equal(later.login.status().reason, '')
})

test('#7852 鎖住時打到一半的字留著；自己按登出才清掉', async () => {
  const w = open(); await w.boot(); await w.pass(5 * HOUR)
  assert.ok(w.locked()); assert.equal(w.cleared, 0)
  const out = open(); await out.boot(); await out.login.logout()
  assert.equal(out.cleared, 1); assert.equal(out.session.signedIn(), false)
})
