import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Window } from 'happy-dom'

const root = new URL('../../../', import.meta.url)
const text = p => fs.readFileSync(new URL(p, root), 'utf8').replace(/\r\n/g, '\n')
const tick = () => new Promise(r => setTimeout(r, 5))
const reply = (status, body) => ({ status, ok: status < 300, json: async () => body, text: async () => body })

async function rig({ actions = ['me'], search = '', signedIn = true, pages, me } = {}) {
  const win = new Window({ url: 'https://console.myasn.app/admin/' + search })
  const w = { win, calls: [], went: [], reloads: 0, actions, me }
  const saved = { document: globalThis.document, DOMParser: globalThis.DOMParser }
  globalThis.document = win.document
  globalThis.DOMParser = win.DOMParser
  const { createAdmin } = await import('../../../site_console/public/admin/main.js')
  win.document.body.innerHTML = '<div id="root"></div>'
  const location = { get hash() { return win.location.hash }, hostname: 'console.myasn.app', origin: 'https://console.myasn.app', pathname: '/admin/', search, assign: u => w.went.push(u), replace: u => w.went.push('→ ' + u), reload: () => { w.reloads++ } }
  if (signedIn) win.sessionStorage.setItem('asnConsoleSession', JSON.stringify({ access: 'a', refresh: 'r', expiresAt: Date.now() + 9e6, loginAt: Date.now(), usedAt: Date.now() }))
  const fetchFn = async (url, init) => {
    w.calls.push(url)
    if (url === '../index.html') return reply(200, text('site_console/public/index.html'))
    if (url.includes('/token')) return reply(200, { access_token: 'new', refresh_token: 'r', expires_in: 3600 })
    if (w.me) return w.me(JSON.parse(init.body).do)
    return w.actions ? reply(200, { ok: true, result: { roles: ['x'], actions: w.actions } }) : reply(403, { error: 'no_permission' })
  }
  const host = { sessionStorage: win.sessionStorage, localStorage: win.localStorage, location, history: { replaceState: (...a) => w.went.push('clean ' + a[2]) }, addEventListener: (...a) => win.addEventListener(...a), setInterval: () => 0 }
  const box = win.document.getElementById('root')
  w.start = async (open = true) => { await createAdmin({ root: box, win: host, fetchFn, pages, open }).start(); await tick() }
  w.seen = () => box.textContent.replace(/\s+/g, ' ').trim()
  w.press = async label => { [...box.querySelectorAll('button')].find(b => b.textContent === label).click(); await tick() }
  w.goTo = async hash => { win.location.hash = hash; win.dispatchEvent(new win.Event('hashchange')); await tick() }
  w.done = async () => { Object.assign(globalThis, saved); await win.happyDOM.close() }
  return w
}
const page = (id, name, needs, show = box => box.append(id + ' 的內容')) => ({ id, name, needs, show })
const PAGES = [page('board', '開發進度', null), page('goods', '商品', 'explore_list')]

test('#7394 沒開放、沒登入：看不到選單，也不去問後台', async () => {
  const shut = await rig()
  await shut.start(false)
  assert.deepEqual([shut.seen(), shut.calls], ['ASN 管理後台還沒開放', []])
  await shut.done()
  const out = await rig({ signedIn: false })
  await out.start()
  assert.deepEqual([out.seen(), out.calls], ['ASN 管理後台用 Google 登入用 GitHub 登入', []])
  await out.press('用 Google 登入')
  assert.match(out.went[0], /^https:\/\/relay\.myasn\.app\/auth\/v1\/authorize\?provider=google&redirect_to=https%3A%2F%2Fconsole\.myasn\.app%2Fadmin%2F%3Fstate%3D/)
  await out.done()
})

test('#7394 登入回來：對得上才換憑證，網址清乾淨；對不上請他再登入', async () => {
  const w = await rig({ signedIn: false, search: '?state=s1&code=c1', pages: PAGES })
  w.win.sessionStorage.setItem('asnBrowserLogin', JSON.stringify({ v: 'v', s: 's1' }))
  await w.start()
  assert.match(w.seen(), /開發進度.*登出.*board 的內容/)
  assert.deepEqual(w.went, ['clean /admin/'])
  await w.done()
  const bad = await rig({ signedIn: false, search: '?state=other&code=c1' })
  bad.win.sessionStorage.setItem('asnBrowserLogin', JSON.stringify({ v: 'v', s: 's1' }))
  await bad.start()
  assert.match(bad.seen(), /登入沒有完成，請再登入一次/)
  assert.deepEqual(bad.calls, [])
  await bad.done()
})

test('#7394 沒有角色：只看到「沒有權限」，換帳號會先登出', async () => {
  const w = await rig({ actions: null })
  await w.start()
  assert.equal(w.seen(), 'ASN 管理後台沒有權限換一個帳號登入')
  await w.press('換一個帳號登入')
  assert.deepEqual([w.reloads, w.win.sessionStorage.getItem('asnConsoleSession')], [1, null])
  await w.done()
})

test('#7394 選單照角色顯示，換頁不重開；看不到的頁直接打網址也進不去', async () => {
  let opened = 0
  const pages = [PAGES[0], page('goods', '商品', 'explore_list', box => { opened++; box.append('商品的內容') })]
  const w = await rig({ actions: ['me', 'explore_list'], pages })
  const names = () => [...w.win.document.querySelectorAll('nav a')].map(a => a.textContent + (a.hasAttribute('aria-current') ? '*' : ''))
  const shown = () => [...w.win.document.querySelectorAll('.page')].filter(b => !b.hidden).map(b => b.textContent)
  await w.start()
  assert.deepEqual([names(), shown()], [['開發進度*', '商品'], ['board 的內容']])
  for (const hash of ['#/goods', '#/board', '#/goods', '#s-prs']) await w.goTo(hash)
  assert.deepEqual([names(), shown(), opened], [['開發進度', '商品*'], ['商品的內容'], 1])
  await w.done()
  const ops = await rig({ actions: ['me'], pages })
  await ops.start()
  await ops.goTo('#/goods')
  assert.deepEqual([[...ops.win.document.querySelectorAll('nav a')].length, ops.win.document.querySelectorAll('.page:not([hidden])').length, opened], [1, 0, 1])
  assert.match(ops.seen(), /沒有權限/)
  await ops.done()
})

test('#7394 開著的頁面：角色被收回，下一個動作就回到「沒有權限」；只是那個動作不行就留在原頁', async () => {
  let act
  const pages = [page('goods', '商品', 'explore_list', (box, { call }) => { act = () => call('explore_get') })]
  const w = await rig({ actions: ['explore_list'], pages })
  await w.start()
  w.me = what => (what === 'me' ? reply(200, { ok: true, result: { actions: ['explore_list'] } }) : reply(403, {}))
  assert.deepEqual([await act(), w.reloads], [{ kind: 'refused' }, 0])
  w.me = () => reply(403, {})
  await act()
  assert.equal(w.reloads, 1)
  await w.done()
})

test('#7394 後台裡的開發進度直接拿原本那一頁，三塊都在；打不開能再試', async () => {
  const { showBoard } = await import('../../../site_console/public/admin/board.js')
  let fail = true
  const pages = [page('board', '開發進度', null, (box, tools) => { if (fail) throw new Error('壞了'); return showBoard(box, { ...tools, load: async () => {} }) })]
  const w = await rig({ pages })
  await w.start()
  assert.match(w.seen(), /這一頁打不開再試一次/)
  fail = false
  await w.press('再試一次')
  const box = w.win.document.querySelector('.page')
  assert.deepEqual([...box.children].map(n => n.id), ['display', 'board', 'key'])
  assert.equal(box.querySelectorAll('section').length, (text('site_console/public/index.html').match(/<section /g) ?? []).length)
  await w.done()
})

test('#7394 登入程式和後端網址跟 ASN 用的是同一份，改了要一起複製過去', () => {
  assert.equal(text('site_console/public/admin/browser-login.mjs'), text('app/ui/lib/account/browser-login.mjs'))
  assert.equal(text('site_console/public/admin/config.mjs'), text('shared/backend-config.mjs'))
})
