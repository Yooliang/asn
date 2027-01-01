import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createLiffLogin } from '../../ui/lib/liff/liff-login.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { createLiffKeep, LIFF_UNSENT_KEY } from '../../ui/lib/liff/liff-keep.mjs'
import { DRAFTS_KEY } from '../../ui/lib/web/web-drafts.mjs'
import { setDraftKeeper } from '../../ui/lib/chat/draft-store.mjs'

const LIFF_PAGE = fs.readFileSync(new URL('../../ui/pages/liff/liff.js', import.meta.url), 'utf8')
const dom = mountComponent({ render: () => null })
globalThis.Vue ??= dom.Vue
const { LIFF_PARTS } = await import('../../ui/lib/liff/liff-parts.mjs')

const HOUR = 3_600_000, MINUTE = 60_000, ME = '~u:aaaa', BASE = 'https://relay.example.test/functions/v1/relay'
const LONG = '星期五下午三點到現場，要帶安全帽和報價單正本'
const shelf = () => { const kept = new Map(); return { getItem: k => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)) }, removeItem: k => { kept.delete(k) } } }
const jwt = (sub, n) => ['h', Buffer.from(JSON.stringify({ sub, n })).toString('base64url'), 's'].join('.')
const answer = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) })

function world(t, { inClient }) {
  const doc = dom.window.document, tab = shelf(), local = shelf(), issued = new Map(), realNow = Date.now
  const w = { ahead: 0, line: '甲', posts: [], lost: false, reloads: 0, trips: 0, tab }
  const rooms = { r1: [{ seq: 1, from: 'x:1', relation: 'other', from_kind: 'human', from_name: '阿明', body: '報價單好了嗎', at: '2026-12-27T00:00:00Z' }], r2: [{ seq: 1, from: 'x:1', relation: 'other', from_kind: 'human', from_name: '阿明', body: '另一群', at: '2026-12-27T00:00:00Z' }] }
  const now = () => realNow() + w.ahead
  Date.now = now
  let idEnds = now() + HOUR, unmount = () => {}
  t.after(() => { Date.now = realNow; setDraftKeeper(null); unmount() })
  const fetchFn = async (url, init) => {
    const u = new URL(url), action = u.searchParams.get('action')
    if (action === 'liff_login') {
      const token = jwt(w.line, issued.size)
      issued.set(token, now())
      return answer(200, { access_token: token })
    }
    if (!(now() - issued.get(init.headers['x-asn-user'].slice(7)) < HOUR)) return answer(401, { error: 'unauthorized' })
    if (action === 'room_list') return answer(200, { rooms: Object.keys(rooms).map(id => ({ id, name: `案子${id}`, members: [{ key: ME, member: ME }], mine: [{ member: ME, unread: 0 }], last_seq: rooms[id].length })), signed: true })
    if (action === 'room_read') return answer(200, { messages: rooms[u.searchParams.get('room')].filter(m => m.seq > Number(u.searchParams.get('since') ?? 0)), last_seq: rooms[u.searchParams.get('room')].length })
    if (action !== 'room_post') return answer(200, {})
    const b = JSON.parse(init.body), list = rooms[b.room]
    w.posts.push({ body: b.body, id: b.client_id })
    if (!list.some(m => m.client === b.client_id)) list.push({ seq: list.length + 1, client: b.client_id, from: ME, relation: 'mine', from_kind: 'human', body: b.body, at: new Date(now()).toISOString() })
    return w.lost ? answer(502, { error: 'bad_gateway' }) : answer(200, { seq: list.length })
  }
  const settle = async () => { for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r)); await dom.nextTick() } }
  w.settle = settle
  w.open = async (path = '/c/r1') => {
    unmount()
    let left = false
    const session = createWebSession({ storage: local })
    const sdk = { init: async () => { if (now() >= idEnds) idEnds = now() + HOUR }, isLoggedIn: () => true, isInClient: () => inClient, logout() {}, login() { w.trips += 1; left = true }, getIDToken: () => 'a.b.c', getDecodedIDToken: () => ({ exp: Math.floor(idEnds / 1000) }) }
    const page = { history: { state: null, pushState(s) { this.state = s }, replaceState(s) { this.state = s } }, location: { pathname: path, search: '', hash: '', reload: () => { left = true } }, addEventListener() {} }
    const login = createLiffLogin({ sdk, liffId: 'x', base: BASE, session, fetchFn, trips: tab, log: () => {}, here: () => `https://line.example.test${path}`, reload: () => { w.reloads += 1; left = true } })
    const host = createLiffHost({ backend: createBackend({ base: BASE, session, fetchFn, log: () => {} }), login, base: BASE, sdk })
    const keep = createLiffKeep({ storage: tab, session, log: () => {} })
    const el = doc.createElement('div')
    doc.body.append(el)
    const { app, done } = mountLiff({ Vue: globalThis.Vue, login, hostCall: host.invoke, page, parts: LIFF_PARTS, screen: { visible: () => true, onVisibility() {}, onFocus() {}, onOnline() {} }, el, log: () => {}, keep })
    unmount = () => { el.__vue_app__?.unmount(); el.remove(); unmount = () => {} }
    await done
    await settle()
    const find = s => el.querySelector(s)
    return {
      app, find, left: () => left,
      text: () => find('textarea').value,
      type: async text => { find('textarea').value = text; find('textarea').dispatchEvent(new dom.window.Event('input')); await settle() },
      send: async () => { find('textarea').closest('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true })); await settle() },
      unsent: () => app.roomView().log.filter(m => m.k === 'unsent').map(m => m.text),
    }
  }
  w.hourLater = () => { w.ahead += HOUR + MINUTE }
  w.back = path => { w.ahead += 3_000; return w.open(path) }
  return w
}

for (const inClient of [true, false]) {
  const where = inClient ? '在 LINE 裡重新載入' : '在瀏覽器去 LINE 登入'
  test(`#8438 ${where}：打到一半的字還在，每個群組各自的`, async t => {
    const w = world(t, { inClient }), p = await w.open()
    await p.type(LONG)
    w.hourLater()
    await p.app.ring({ kind: 'room' })
    await w.settle()
    assert.deepEqual([p.left(), w.reloads, w.trips], [true, inClient ? 1 : 0, inClient ? 0 : 1])
    const again = await w.back()
    assert.equal(again.text(), LONG)
    await again.app.go({ kind: 'room', id: 'r2' })
    await w.settle()
    assert.equal(again.text(), '')
  })

  test(`#8438 ${where}時剛好按傳送：回來寫著沒有送到，重送只有一則`, async t => {
    const w = world(t, { inClient }), p = await w.open()
    await p.type(LONG)
    w.hourLater()
    await p.send()
    assert.deepEqual([p.left(), w.posts], [true, []])
    const again = await w.back()
    assert.deepEqual([again.unsent(), again.text()], [[LONG], ''])
    assert.match(again.find('.unsent').textContent, /重送/)
    await again.app.actUnsent(again.app.roomView().log.at(-1).n, 'retry')
    await w.settle()
    assert.deepEqual([again.unsent(), w.posts.map(m => m.body)], [[], [LONG]])
    assert.deepEqual((await w.back()).unsent(), [])
  })
}

test('#8438 後台收到了、回應沒回來就重新載入：重送帶同一個編號，不會變兩則', async t => {
  const w = world(t, { inClient: true }), p = await w.open()
  w.lost = true
  await p.type('好')
  await p.send()
  w.lost = false
  const again = await w.back()
  for (const m of again.app.roomView().log.filter(m => m.k === 'unsent')) await again.app.actUnsent(m.n, 'retry')
  await w.settle()
  assert.equal(new Set(w.posts.map(m => m.id)).size, 1)
  assert.deepEqual(again.app.roomView().log.filter(m => m.text === '好').length, 1)
  assert.deepEqual((await w.back()).unsent(), [])
})

test('#8438 換另一個 LINE 帳號進來：看不到前一位的字，也不留在這台', async t => {
  const w = world(t, { inClient: true }), p = await w.open()
  await p.type('給甲看的')
  w.hourLater()
  await p.send()
  await p.type('又打了一半')
  assert.ok(w.tab.getItem(LIFF_UNSENT_KEY) && w.tab.getItem(DRAFTS_KEY))
  w.line = '乙'
  const other = await w.back()
  assert.deepEqual([other.unsent(), other.text()], [[], ''])
  assert.deepEqual([w.tab.getItem(LIFF_UNSENT_KEY), w.tab.getItem(DRAFTS_KEY)], [null, null])
})

test('#8438 LINE 入口那一頁有接：存在分頁暫存，認登入的帳號', () => {
  assert.match(LIFF_PAGE, /mountLiff\(\{[^\n]*keep: createLiffKeep\(\{ storage: sessionStore\(\), session: webSession \}\)/)
})
