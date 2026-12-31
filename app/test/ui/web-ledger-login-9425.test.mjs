import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NOW, ask, kept, readAll, rest, until, used } from '../helpers/web-ledger-rig.mjs'
import { ROOM } from '../helpers/ledger-room-rig.mjs'
import { startBrowserLogin } from '../../ui/lib/account/browser-login.mjs'
import { createIdleWatch } from '../../ui/lib/web/web-idle-watch.mjs'

test('#9425 登入著重開：還在；密碼沒有寫進瀏覽器的任何儲存', async t => {
  const { w } = await used(t)
  const again = w.open()
  await again.login.boot()
  await readAll(again)
  assert.equal(w.back.b.calls.at(-1).held_to, 3)
  const { key } = w.keys.get('login-1')
  for (const s of [w.store, w.tabStore]) assert.equal([...s.m.values()].join('\n').includes(key), false)
})

test('#9425 按登出：瀏覽器存的全部清掉，後台那把也沒了；登出後才寫完的不會留下', async t => {
  const { w, tab } = await used(t)
  w.back.b.say('登出前最後一則')
  tab.api.rooms.landed(ROOM, w.back.b.pushed(4))
  await tab.login.logout()
  await rest(40)
  assert.deepEqual([kept(w.idb), w.keys.size], [[], 0])
  const next = w.open()
  await next.login.boot()
  await rest(40)
  assert.deepEqual([kept(w.idb), next.asked], [[], []])
})

test('#9425 登出時還在路上的那一頁，回來後不會再存', async t => {
  const { w, tab } = await used(t)
  const real = w.back.b.readRoom.bind(w.back.b)
  let go
  w.back.b.readRoom = async a => { const r = await real(a); await new Promise(ok => { go = ok }); return r }
  w.back.b.say('還在路上')
  const late = tab.api.rooms.read(ask({ since: 3 }))
  await until(() => go)
  await tab.login.logout()
  go()
  await late
  await rest(40)
  assert.deepEqual(kept(w.idb), [])
})

test('#9425 同一個瀏覽器的另一個分頁：跟著登出，也不會再寫回去', async t => {
  const { w, tab } = await used(t)
  const other = w.open()
  await other.login.boot()
  await readAll(other)
  const oldValue = w.store.getItem('asnBrowserCredential')
  await tab.login.logout()
  w.back.b.say('另一個分頁收到的')
  other.api.rooms.landed(ROOM, w.back.b.pushed(4))
  other.login.storageChanged({ key: 'asnBrowserCredential', newValue: null, oldValue })
  await rest(40)
  assert.deepEqual(kept(w.idb), [])
})

test('#9425 從別台登出、登入滿 14 天、閒置到期：下次打開或下一個請求就清掉', async t => {
  const gone = await used(t)
  gone.tab.login.expireFromBackend('unauthorized', gone.tab.session.token())
  await rest(40)
  assert.deepEqual(kept(gone.w.idb), [])
  for (const days of [14, 1]) {
    const { w } = await used(t)
    w.pass(days * 86400000)
    const later = w.open()
    await later.login.boot()
    await rest(40)
    assert.equal(later.session.signedIn(), false)
    assert.deepEqual(kept(w.idb), [], `${days} 天`)
  }
})

test('#9425 沒登出就換另一個帳號登入：上一個帳號的清掉，讀不到', async t => {
  const { w } = await used(t)
  w.signIn('u2', 'login-2')
  const next = w.open()
  await next.login.boot()
  await readAll(next)
  assert.equal(w.back.b.calls.at(-1).held_to, undefined)
  await until(() => kept(w.idb).length === 3)
  assert.ok(kept(w.idb).every(([k]) => k.startsWith(`${w.keys.get('login-2').id}/`)))
})

test('#9425 用 PIN 鎖住：密文留著、分頁裡的密碼收起來；打開後重開還能用', async t => {
  const { w, tab } = await used(t, { pin: true })
  await tab.login.lock()
  assert.equal(w.reloads.length, 1)
  const locked = w.open()
  await locked.login.boot()
  await rest(40)
  assert.deepEqual([locked.session.signedIn(), kept(w.idb).length, locked.asked], [false, 3, []])
  assert.equal(await tab.vault.load(`book:${ROOM}`), null, '原本那一頁也解不開了')
  w.server.locked = false
  createIdleWatch({ session: tab.session, storage: w.store, now: () => NOW }).begin()
  const opened = w.open()
  await opened.login.boot()
  await readAll(opened)
  assert.equal(w.back.b.calls.at(-1).held_to, 3)
})

test('#9425 網頁關著時登入就沒了：下次打開沒有憑證，先前存的照樣清掉', async t => {
  const { w } = await used(t)
  w.store.removeItem('asnBrowserCredential')
  const later = w.open()
  await later.login.boot()
  await rest(40)
  assert.deepEqual([later.session.signedIn(), kept(w.idb), later.asked], [false, [], []])
})

test('#9425 登入完成的當下就先清掉先前存的，不等新密碼', async t => {
  const { w } = await used(t)
  w.store.removeItem('asnBrowserCredential')
  const url = await startBrowserLogin({ base: 'https://b.test', provider: 'google', storage: w.tabStore, origin: 'https://w.test', pathname: '/' })
  const state = new URL(new URL(url).searchParams.get('redirect_to')).searchParams.get('state')
  const back = w.open({ search: `?state=${state}&code=c`, fetchFn: async () => new Response(JSON.stringify({ access_token: w.accessOf('u1', 'login-9'), refresh_token: 'r', expires_in: 3600 })) })
  await back.login.boot()
  await rest(40)
  assert.deepEqual([back.session.signedIn(), kept(w.idb), back.asked], [true, [], []])
})

test('#9425 同一個人在另一個分頁又登入一次：這一頁改用新的密碼，舊的不留', async t => {
  const { w, tab } = await used(t)
  const oldValue = w.store.getItem('asnBrowserCredential')
  w.signIn('u1', 'login-2')
  tab.login.storageChanged({ key: 'asnBrowserCredential', newValue: w.store.getItem('asnBrowserCredential'), oldValue })
  await readAll(tab)
  await until(() => kept(w.idb).length === 3 && kept(w.idb).every(([k]) => k.startsWith(`${w.keys.get('login-2').id}/`)))
  assert.equal(tab.asked.length, 2)
})

test('#9425 瀏覽器把資料庫連線關了：登出時重開一條，照樣清乾淨', async t => {
  const { w, tab } = await used(t)
  for (const line of w.idb.lines) line.dead = true
  await tab.vault.wipe()
  assert.deepEqual([kept(w.idb), tab.lines], [[], []])
})
