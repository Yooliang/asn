import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { closeAtEnd } from './_pglite_close.mjs'
import { skip, world } from './_retry_world.mjs'
import { handleLiffLogin, LIFF_IP_MAX_PER_HOUR, LIFF_LINE_MAX_PER_5_MIN } from '../functions/_shared/liff_login.ts'

closeAtEnd()
const ORIGIN = 'https://liff.test', CHANNEL = '1234567890'
const FULL = LIFF_IP_MAX_PER_HOUR, LINE_MAX = LIFF_LINE_MAX_PER_5_MIN
const lineOf = n => 'U' + String(n).padStart(32, '0')
const word = 'a'.repeat(12)

async function boot() {
  const { db, rpc } = await world()
  const login = async (n, ip = '10.0.0.1', real = true) => {
    const deps = {
      env: k => ({ ASN_LINE_LOGIN_CHANNEL_ID: CHANNEL, ASN_LIFF_ORIGINS: ORIGIN })[k],
      rpc: async (fn, args) => fn === 'asn_relay_line_login_hit' ? rpc(fn, args)
        : { data: fn === 'asn_relay_line_identity_find' ? { user_id: `user-${n}`, auth_email: 'x@line.invalid' } : { ok: true }, error: null },
      fetch: async () => real ? { ok: true, status: 200, json: async () => ({ iss: 'https://access.line.me', sub: lineOf(n), aud: CHANNEL, exp: Date.now() / 1000 + 600, name: '小明' }) }
        : { ok: false, status: 400, json: async () => ({}) },
      sha256Hex: async s => createHash('sha256').update(s).digest('hex'), randomHex: () => 'r', now: () => Date.now(),
      auth: { createUser: async () => null, deleteUser: async () => {}, generateTokenHash: async () => 'h', exchange: async () => ({ access_token: 'a', refresh_token: 'r', expires_in: 3600, expires_at: null }) },
    }
    const r = await handleLiffLogin(deps, { origin: ORIGIN, ip, device: 'browser-device-0001', body: { id_token: `${word}.${word}.${word}` }, register: async () => ({ kind: 'web' }) })
    return r.status === 200 ? 'ok' : r.body.error
  }
  const times = async (n, run) => { const out = {}; for (let i = 0; i < n; i++) { const r = await run(i); out[r] = (out[r] ?? 0) + 1 } return out }
  return { db, login, times }
}

test('#8685 同一個網路一小時內，不同的人用 LINE 登入滿 600 次都進得去，第 601 次才擋；別的網路不受影響', { skip }, async () => {
  const w = await boot()
  assert.equal(FULL, 600)
  assert.deepEqual(await w.times(FULL, i => w.login(i)), { ok: FULL })
  assert.equal(await w.login(9001), 'rate_limited')
  assert.equal(await w.login(9001, '10.0.0.2'), 'ok')
  await w.db.exec(`update relay.line_login_hits set at = at - interval '61 minutes'`)
  assert.equal(await w.login(9001), 'ok')
})

test('#8685 每個人五分鐘 10 次的上限照舊，換網路也一樣；被擋的那次仍算在網路的次數上', { skip }, async () => {
  const w = await boot()
  assert.deepEqual(await w.times(LINE_MAX, i => w.login(1, `10.0.1.${i}`)), { ok: LINE_MAX })
  assert.equal(await w.login(1, '10.0.2.1'), 'line_too_often')
  assert.deepEqual(await w.times(FULL - 1, i => w.login(100 + i, '10.0.2.1')), { ok: FULL - 1 })
  assert.equal(await w.login(9002, '10.0.2.1'), 'rate_limited')
})

test('#8685 拿假憑證亂試也算在網路的次數上，而且在問 LINE 之前就擋', { skip }, async () => {
  const w = await boot()
  assert.deepEqual(await w.times(FULL + 1, () => w.login(1, '10.0.3.1', false)), { unauthorized: FULL, rate_limited: 1 })
})
