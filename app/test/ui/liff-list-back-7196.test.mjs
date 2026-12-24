import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { WAKE_GAP_MS } from '../../ui/lib/core/paced-query.mjs'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { createLiffHost } from '../../ui/lib/liff/liff-host.mjs'
import { LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'

globalThis.crypto ??= webcrypto

const ROOM = (id, last, unread = 0) => ({ id, name: `群組${id}`, members: [{ member: '~u:a' }, { member: '~u:b' }], mine: [{ member: '~u:a', unread }], last_body: last, last_seq: 1, read_seq: 1, last_at: '2026-12-23T01:00:00Z' })

async function openAt(path, server) {
  const session = createWebSession({ storage: { getItem: () => null, setItem: () => {} } })
  session.setToken('t')
  const calls = []
  const backend = createBackend({ base: 'https://relay.example.test', session, log: () => {}, fetchFn: async url => {
    const action = new URL(url).searchParams.get('action')
    calls.push(action)
    const [status, body] = server.down ? [500, {}] : server.revoked ? [401, {}] : [200, action === 'room_list' ? { rooms: server.rooms, left_rooms: server.left ?? [] } : { messages: [] }]
    return { ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) }
  } })
  const login = { boot: async () => ({ ok: true }), renew: async () => ({ ok: false, reason: 'unusable' }) }
  const on = {}
  const page = { location: { pathname: path }, history: { pushState: (_s, _t, p) => { page.location.pathname = p }, replaceState: (_s, _t, p) => { page.location.pathname = p } }, addEventListener: (k, fn) => { on[k] = fn } }
  const screen = { visible: () => true, onFocus: fn => { on.focus = fn }, onVisibility: () => {} }
  const m = mountLiff({ Vue: { reactive: x => x, createApp: () => ({ component: () => {}, mount: () => {} }) }, login, hostCall: createLiffHost({ backend, login }).invoke, page, screen, log: () => {} })
  await m.done
  const settle = () => new Promise(r => setTimeout(r, 5))
  return { app: m.app, calls, page, back: async to => { page.location.pathname = to; on.popstate(); await settle() }, front: async () => { on.focus(); await settle() } }
}

test('#7196 點到「已移出」的群組、認不得的網址：按上一頁回得到清單', async () => {
  const server = { rooms: [ROOM('r1', '好')], left: [{ id: 'r9', name: '舊群組' }] }
  const w = await openAt('/', server)
  assert.equal(await w.app.go({ kind: 'room', id: 'r9' }), 'unusable')
  assert.equal(w.app.state.text, LIFF_TEXT.unusable)
  await w.back('/')
  assert.equal(w.app.state.page, 'list')
  assert.deepEqual(w.app.state.rooms.map(r => r.id), ['r1'])
  const odd = await openAt('/photo', server)
  assert.equal(odd.app.state.page, 'unusable')
  await odd.back('/')
  assert.equal(odd.app.state.page, 'list')
})

test('#7196 登入用不了：按上一頁仍停在無法使用頁，不再打後台', async () => {
  const server = { rooms: [], revoked: true }
  const w = await openAt('/', server)
  assert.equal(w.app.state.page, 'unusable')
  const n = w.calls.length
  await w.back('/')
  assert.equal(w.app.state.page, 'unusable')
  assert.equal(w.calls.length, n)
})

test('#7196 停在清單切到別的 App 再回來：未讀與最後一句更新；太快回來不打；讀不到就留著原本的', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const server = { rooms: [ROOM('r1', '好')] }
  const w = await openAt('/', server)
  const n = w.calls.length
  server.rooms = [ROOM('r1', '新的一句', 2), ROOM('r2', '新群組')]
  now += WAKE_GAP_MS - 1
  await w.front()
  assert.equal(w.calls.length, n)
  now += WAKE_GAP_MS
  await w.front()
  assert.deepEqual(w.app.state.rooms.map(r => [r.id, r.last, r.unread]).sort(), [['r1', '新的一句', 2], ['r2', '新群組', 0]])
  server.down = true
  now += WAKE_GAP_MS
  await w.front()
  assert.equal(w.app.state.list, 'ready')
  assert.equal(w.app.state.rooms.length, 2)
})
