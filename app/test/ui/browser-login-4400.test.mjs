import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import * as B from '../../ui/lib/account/browser-login.mjs'
import * as L from '../../../site_official/public/link/logic.mjs'

globalThis.crypto ??= webcrypto

const BASE = 'https://relay.example.test'
const ANON = 'anon-key'
const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), size: () => m.size } }
const seq = (...bytes) => ({ getRandomValues: a => { for (let i = 0; i < a.length; i++) a[i] = bytes[i % bytes.length]; return a } })
const reply = (status, body) => async () => ({ status, json: async () => body })

test('#4400 兩邊產 state 與驗證碼的規則一致：同樣的亂數得到同樣的字，長度與字元集相同', async () => {
  for (const r of [seq(0, 255, 17, 250, 3), seq(1), seq(255), seq(62, 63, 64)]) {
    const real = globalThis.crypto.getRandomValues
    globalThis.crypto.getRandomValues = a => r.getRandomValues(a)
    try {
      assert.equal(B.newVerifier(r), L.newVerifier())
      assert.equal(B.newState(r), L.newState())
    } finally { globalThis.crypto.getRandomValues = real }
  }
  assert.match(B.newVerifier(), /^[A-Za-z0-9_-]{43}$/)
  assert.match(B.newState(), /^[A-Za-z0-9_-]{22}$/)
  assert.notEqual(B.newVerifier(), B.newVerifier())
  for (const v of ['abc', B.newVerifier()]) assert.equal(await B.challengeOf(v), await L.challengeOf(v))
})

test('#4400 授權網址與換權杖請求：只認 Google 與 GitHub，帶驗證挑戰與回來的位址', () => {
  assert.equal(B.buildAuthorizeUrl({ base: BASE, provider: 'evil', state: 's', challenge: 'c', redirect: 'https://app.example.test/p' }), null)
  const raw = B.buildAuthorizeUrl({ base: BASE, provider: 'github', state: 's', challenge: 'chal', redirect: B.returnUrl('https://app.example.test', '/pages/list/list.html', 'st') })
  assert.ok(raw.includes('redirect_to=https%3A%2F%2Fapp.example.test%2Fpages%2Flist%2Flist.html%3Fstate%3Dst&'))
  const url = new URL(raw)
  assert.equal(url.origin + url.pathname, `${BASE}/auth/v1/authorize`)
  assert.equal(url.searchParams.get('provider'), 'github')
  assert.equal(url.searchParams.get('redirect_to'), 'https://app.example.test/pages/list/list.html?state=st')
  assert.equal(url.searchParams.get('code_challenge'), 'chal')
  assert.equal(url.searchParams.get('code_challenge_method'), 's256')
  const req = B.buildTokenRequest({ base: BASE, anon: ANON, authCode: 'ac', verifier: 'vv' })
  assert.equal(req.url, `${BASE}/auth/v1/token?grant_type=pkce`)
  assert.equal(req.init.headers.apikey, ANON)
  assert.deepEqual(JSON.parse(req.init.body), { auth_code: 'ac', code_verifier: 'vv' })
})

async function begin(storage) {
  const url = await B.startBrowserLogin({ base: BASE, provider: 'google', storage, origin: 'https://app.example.test', pathname: '/pages/list/list.html' })
  return new URL(url).searchParams.get('redirect_to').split('state=')[1]
}

test('#4400 登入來回：state 相符換到權杖，取回後暫存一個字都不剩', async () => {
  const storage = memory()
  const state = await begin(storage)
  assert.equal(storage.size(), 1)
  let sent = null
  const out = await B.finishBrowserLogin({ base: BASE, anon: ANON, storage, search: `?state=${state}&code=abc`, now: 1000, fetchFn: async (u, i) => { sent = { u, i }; return { status: 200, json: async () => ({ access_token: 'AT', refresh_token: 'RT', expires_in: 60 }) } } })
  assert.deepEqual(out, { ok: true, access: 'AT', refresh: 'RT', expiresAt: 61000 })
  assert.equal(storage.size(), 0)
  assert.equal(JSON.parse(sent.i.body).auth_code, 'abc')
})

test('#4400 state 對不上、重複使用、沒暫存、被拒絕都不換權杖，而且暫存照樣清掉', async () => {
  let calls = 0
  const fetchFn = async () => { calls += 1; return { status: 200, json: async () => ({ access_token: 'AT' }) } }
  const run = (storage, search) => B.finishBrowserLogin({ base: BASE, anon: ANON, storage, search, fetchFn })
  let storage = memory(); await begin(storage)
  assert.deepEqual(await run(storage, '?state=other&code=abc'), { ok: false, code: 'state' })
  assert.equal(storage.size(), 0)
  storage = memory(); const state = await begin(storage)
  assert.equal((await run(storage, `?state=${state}&code=abc`)).ok, true)
  assert.deepEqual(await run(storage, `?state=${state}&code=abc`), { ok: false, code: 'state' })
  assert.deepEqual(await run(memory(), '?state=x&code=abc'), { ok: false, code: 'state' })
  storage = memory(); const s2 = await begin(storage)
  assert.deepEqual(await run(storage, `?state=${s2}&error=access_denied`), { ok: false, code: 'denied' })
  assert.equal(storage.size(), 0)
  assert.deepEqual(await run(memory(), ''), { ok: false, code: 'none' })
  storage = memory(); await begin(storage)
  assert.deepEqual(await run(storage, '?error=access_denied'), { ok: false, code: 'denied' })
  assert.equal(storage.size(), 0)
  assert.equal(calls, 1)
})

test('#4400 換權杖失敗：連不上、非 200、沒有權杖各有各的代碼', async () => {
  const one = async fetchFn => { const storage = memory(); const state = await begin(storage); return B.finishBrowserLogin({ base: BASE, anon: ANON, storage, search: `?state=${state}&code=a`, fetchFn }) }
  assert.deepEqual(await one(async () => { throw new Error('x') }), { ok: false, code: 'network' })
  assert.deepEqual(await one(reply(400, { error: 'bad' })), { ok: false, code: 'token' })
  assert.deepEqual(await one(reply(200, {})), { ok: false, code: 'token' })
  const ok = await one(reply(200, { access_token: 'A' }))
  assert.equal(ok.ok, true)
  assert.equal(ok.refresh, '')
})
