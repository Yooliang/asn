import test from 'node:test'
import assert from 'node:assert/strict'
import { bytesBase64, sendAttachment } from '../../ui/lib/web/web-attach.mjs'
import { createBackend, WEB_USER_HEADER } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const BASE = 'https://relay.example.test/relay'
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3])
const ITEM = { kind: 'image', name: 'a.webp', data: bytesBase64(WEBP), room: 'g1', client_id: '0f8fad5b-d9cb-469f-a165-70867728950f' }

function world() {
  const calls = []
  let lapsed = false
  const session = createWebSession({ storage: { getItem: () => null, setItem() {} }, random: { getRandomValues: a => a.fill(1) } })
  session.setToken('tok-old')
  const prepare = async () => { if (lapsed && session.token() === 'tok-old') session.setToken('tok-new') }
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) })
  const fetchFn = async (url, init) => {
    if (url.endsWith('/up')) { calls.push({ put: init.headers[WEB_USER_HEADER] ?? null }); lapsed = true; return { ok: true } }
    const action = new URL(url).searchParams.get('action')
    const user = init.headers[WEB_USER_HEADER]
    calls.push({ action, user })
    if (lapsed && user === 'Bearer tok-old') return reply(401, { error: 'jwt_expired' })
    if (action === 'attach_init') return reply(200, { id: ID, upload_url: 'https://relay.example.test/up' })
    if (action === 'room_post') return reply(200, { seq: 1 })
    return reply(200, {})
  }
  const backend = createBackend({ base: BASE, session, fetchFn, log: () => {}, prepare })
  return { calls, send: () => sendAttachment({ backend, base: BASE, fetchFn, log: () => {} }, ITEM, {}) }
}

test('網頁版傳大檔：登入憑證在上傳中途過期，上傳網址不靠登入憑證；之後每一步先換新憑證，只傳一份', async () => {
  const { calls, send } = world()
  const r = await send()
  assert.equal(r.seq, 1)
  assert.deepEqual(calls, [
    { action: 'attach_init', user: 'Bearer tok-old' },
    { put: null },
    { action: 'attach_commit', user: 'Bearer tok-new' },
    { action: 'room_post', user: 'Bearer tok-new' },
  ])
})
