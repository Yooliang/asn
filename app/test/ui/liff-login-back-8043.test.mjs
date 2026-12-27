import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLiffLogin } from '../../ui/lib/liff/liff-login.mjs'

const PAGE = { origin: 'https://line.example.test', pathname: '/i/Ab3dEf9hIjKlMn0pQrStUv', search: '?code=x&state=y', hash: '#z', reloads: 0, reload() { this.reloads += 1 } }
const session = { deviceId: () => 'D', setToken() {}, clearToken() {}, signedIn: () => false }

const open = async ({ loggedIn, inClient, exp }, step) => {
  const asked = []
  const sdk = { init: async () => {}, isLoggedIn: () => loggedIn, isInClient: () => inClient, login: opts => { asked.push(opts) }, logout() {}, getIDToken: () => 'a.b.c', getDecodedIDToken: () => ({ exp }) }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const page = { ...PAGE }
  Object.defineProperty(globalThis, 'location', { value: page, configurable: true })
  try {
    const login = createLiffLogin({ sdk, liffId: 'x', base: 'https://relay.example.test', session, fetchFn: async () => ({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) }), now: () => 10_000, log: () => {} })
    return { out: await login[step](), asked, reloads: page.reloads }
  } finally {
    if (before) Object.defineProperty(globalThis, 'location', before)
    else delete globalThis.location
  }
}
const HERE = [{ redirectUri: 'https://line.example.test/i/Ab3dEf9hIjKlMn0pQrStUv' }]

test('#8043 在瀏覽器打開：去 LINE 登入時帶上現在這一頁，登入完回到同一個邀請', async () => {
  const { out, asked } = await open({ loggedIn: false, inClient: false, exp: Infinity }, 'boot')
  assert.deepEqual(out, { ok: false, reason: 'redirecting' })
  assert.deepEqual(asked, HERE, '只帶站台和路徑，上一次登入留下的參數不帶')
})

test('#8043 在瀏覽器用到一半登入到期：重新登入也回到原本那一頁', async () => {
  for (const step of ['boot', 'renew', 'signup']) {
    const { out, asked } = await open({ loggedIn: true, inClient: false, exp: 1 }, step)
    assert.deepEqual(out, { ok: false, reason: 'redirecting' }, step)
    assert.deepEqual(asked, HERE, step)
  }
})

test('#8043 在 LINE 裡面登入到期：照舊重新載入，不去 LINE 登入', async () => {
  const { asked, reloads } = await open({ loggedIn: true, inClient: true, exp: 1 }, 'renew')
  assert.deepEqual([asked, reloads], [[], 1])
})
