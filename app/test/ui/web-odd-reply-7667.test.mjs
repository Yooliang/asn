import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createCredentialStore, renewCredential } from '../../ui/lib/account/browser-credential.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'

const HTML = '<!DOCTYPE html><title>Attention Required! | Cloudflare</title>'
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }

async function renew(status, text) {
  const store = createCredentialStore({ storage: memory(), now: () => 5000 })
  store.save({ access: 'AT', refresh: 'RT', expiresAt: 1000 })
  const out = await renewCredential({ base: 'https://r.example.test', anon: 'a', store, fetchFn: async () => new Response(text, { status }), locks: null, now: () => 5000 })
  return { code: out.code, kept: store.load() !== null }
}

test('#7667 換登入時收到防火牆或防護頁的網頁、閘道自己的錯誤：登入留著', async () => {
  for (const status of [400, 401, 403, 404]) assert.deepEqual(await renew(status, HTML), { code: 'token', kept: true }, String(status))
  assert.deepEqual(await renew(401, JSON.stringify({ message: 'No API key found in request' })), { code: 'token', kept: true })
  assert.deepEqual(await renew(400, 'null'), { code: 'token', kept: true })
})

test('#7667 登入服務明說失效才清掉，新舊兩種回覆寫法都認得', async () => {
  for (const body of [{ code: 400, error_code: 'refresh_token_not_found' }, { code: 'session_expired' }, { error: 'invalid_grant' }, { error_code: 'refresh_token_already_used' }, { error_code: 'user_banned' }]) {
    assert.deepEqual(await renew(400, JSON.stringify(body)), { code: 'signed_out', kept: false }, JSON.stringify(body))
  }
  assert.deepEqual(await renew(500, JSON.stringify({ error_code: 'session_expired' })), { code: 'token', kept: true })
})

test('#7667 認得的失效代碼跟電腦版是同一份', async () => {
  const rust = readFileSync(new URL('../../src-tauri/src/accounts/auth.rs', import.meta.url), 'utf8')
  const verdict = rust.slice(rust.indexOf('fn refresh_verdict'), rust.indexOf('_ => RefreshVerdict::Doubtful'))
  const codes = [...new Set([...verdict.matchAll(/"([a-z]+(?:_[a-z]+)+)"/g)].map(m => m[1]))]
  assert.ok(codes.length >= 6, codes.join())
  for (const code of codes) assert.deepEqual(await renew(400, JSON.stringify({ error_code: code })), { code: 'signed_out', kept: false }, code)
})

test('#7667 平常呼叫收到 401：後台說的才登出，中間設備的網頁不登出', async () => {
  const ask = async text => {
    let out = 0
    const backend = createBackend({ base: 'https://r.example.test', session: { signedIn: () => true, token: () => 'AT', deviceId: () => 'D' }, fetchFn: async () => new Response(text, { status: 401 }), log: () => {}, onSignedOut: () => { out += 1 } })
    await assert.rejects(() => backend.call('list'))
    return out
  }
  assert.equal(await ask(HTML), 0)
  assert.equal(await ask(JSON.stringify({ error: 'unauthorized' })), 1)
})
