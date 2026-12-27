import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AUTH_LOST_EVENT, createReloginWatch } from '../../ui/lib/account/relogin-bar.mjs'
import { LOGIN_OUT_URL } from '../../ui/lib/account/login.mjs'
import { loginSubText } from '../../ui/lib/account/login-text.mjs'

const mk = ({ hasNode = true, signedIn = true } = {}) => {
  const cur = { signedIn, fail: false, outs: 0 }
  const w = createReloginWatch({ status: async () => { if (cur.fail) throw new Error('x'); return { signed_in: cur.signedIn } }, hasNode: () => hasNode, onOut: () => { cur.outs++ } })
  return { w, cur }
}
const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')

test('用到一半登入被清掉：收到事件馬上回登入畫面，只回一次', async () => {
  const { w, cur } = mk()
  let fire = null
  w.attach({ subscribe: (name, f) => { assert.equal(name, AUTH_LOST_EVENT); fire = f; return () => {} } })
  await w.start()
  assert.equal(cur.outs, 0)
  cur.signedIn = false
  fire()
  await new Promise(r => setTimeout(r, 0))
  assert.equal(cur.outs, 1)
  await w.refresh()
  await w.refresh()
  assert.equal(cur.outs, 1)
})

test('例行檢查要連續兩次都沒登入才回登入畫面，一次讀不到不算', async () => {
  const { w, cur } = mk()
  await w.start()
  cur.signedIn = false
  await w.refresh()
  assert.equal(cur.outs, 0)
  cur.signedIn = true
  await w.refresh()
  cur.signedIn = false
  await w.refresh()
  assert.equal(cur.outs, 0)
  await w.refresh()
  assert.equal(cur.outs, 1)
})

test('後台說 401、但登入還在：留在名單，照舊提醒', async () => {
  const { w, cur } = mk()
  await w.start()
  await w.noteError(new Error('後台回 401'))
  await w.noteRooms({ rooms: [], signed: false, reason: 'login_expired' })
  await w.refresh()
  await w.refresh()
  assert.equal(cur.outs, 0)
  assert.equal(w.st.show, true)
})

test('讀狀態出錯、還沒建立設備：都不回登入畫面', async () => {
  const a = mk()
  a.cur.fail = true
  await a.w.refresh({ force: true })
  await a.w.refresh({ force: true })
  assert.equal(a.cur.outs, 0)
  const b = mk({ hasNode: false, signedIn: false })
  await b.w.refresh({ force: true })
  await b.w.refresh()
  assert.equal(b.cur.outs, 0)
})

test('登入畫面說得出為什麼回來', () => {
  assert.equal(loginSubText(LOGIN_OUT_URL.slice(LOGIN_OUT_URL.indexOf('?')), 'computer'), '登入過期了，請重新登入。')
  assert.equal(loginSubText('', 'phone'), '登入後，這支手機會自動出現在你的名單裡。')
})

test('登入頁的副標接的是這一句，不是寫死的字', () => {
  assert.match(read('pages/login/login.html'), /<p class="login-sub">\{\{ sub \}\}<\/p>/)
  const js = read('pages/login/login.js')
  assert.match(js, /const sub = computed\(\(\) => loginSubText\(location\.search, device\)\)/)
  assert.match(js.slice(js.indexOf('return { INVITE_HELD_TEXT')).split('\n')[0], /[ ,]sub,/)
})

test('回登入畫面前先關掉分開的對話和面板視窗；網頁版走它自己的登入', () => {
  const src = read('pages/list/core-roster.mjs')
  const body = src.slice(src.indexOf('async function leaveToLogin'), src.indexOf('const rosterFailWatch'))
  assert.ok(body.indexOf('windowApi.closeChats()') > 0 && body.indexOf('windowApi.closeAllPanels()') > 0)
  assert.ok(body.indexOf('location.replace(LOGIN_OUT_URL)') > body.indexOf('closeChats'))
  assert.match(src, /onOut: isWeb \|\| info\.shot \? null : \(\) => void leaveToLogin\(\)/)
})
