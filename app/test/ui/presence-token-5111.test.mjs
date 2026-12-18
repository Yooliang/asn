import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  handlePresenceToken, PRESENCE_PER_HOUR, PRESENCE_PER_MINUTE, PRESENCE_SECRET_ENV, presenceClaims, signHs256,
} from '../../../supabase/functions/_shared/presence_token.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const FN = 'supabase/functions'

const TEST_SECRET = 'test-only-secret-' + 'k'.repeat(32)
const NOW_MS = 1_800_000_000_123
const ME_A = { id: 'node-aaaa1111', tenant_id: '0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8' }
const ME_B = { id: 'node-bbbb2222', tenant_id: ME_A.tenant_id }

const envOf = (m) => (k) => m[k]
const ON = envOf({ [PRESENCE_SECRET_ENV]: TEST_SECRET })
const OPEN = { take: () => true }
const deps = (over = {}) => ({ env: ON, now: () => NOW_MS, limiter: OPEN, ...over })

const b64uToBuf = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
const parts = token => token.split('.')
const claimsOf = token => JSON.parse(b64uToBuf(parts(token)[1]).toString('utf8'))
const headerOf = token => JSON.parse(b64uToBuf(parts(token)[0]).toString('utf8'))
const signedBy = (secret, token) => {
  const [h, b] = parts(token)
  return crypto.createHmac('sha256', secret).update(`${h}.${b}`).digest('base64url')
}

async function withLogs(fn) {
  const lines = []
  const saved = { ...console }
  for (const k of ['log', 'info', 'warn', 'error']) console[k] = (...a) => lines.push(a.map(String).join(' '))
  try { return { res: await fn(), lines } } finally { Object.assign(console, saved) }
}

test('沒設簽發秘密：回 404，不問限流、不簽', async () => {
  let asked = 0
  const limiter = { take: () => { asked++; return true } }
  for (const env of [envOf({}), envOf({ [PRESENCE_SECRET_ENV]: '' })]) {
    const res = await handlePresenceToken(deps({ env, limiter }), ME_A, false)
    assert.equal(res.status, 404)
    assert.deepEqual(await res.json(), { error: 'not_found' })
  }
  assert.equal(asked, 0)
})

test('設了秘密：回三段憑證、有效期、頻道名，且不准快取', async () => {
  const res = await handlePresenceToken(deps(), ME_A, false)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const body = await res.json()
  assert.deepEqual(Object.keys(body).sort(), ['expires_in', 'token', 'topic'])
  assert.equal(parts(body.token).length, 3)
  assert.equal(body.expires_in, 1800)
  assert.equal(body.topic, `asn-pres-${ME_A.tenant_id}`)
})

test('憑證內容：標頭、宣告、三十分鐘有效、沒有 nbf、簽章用獨立算法驗得過', async () => {
  const { token } = await (await handlePresenceToken(deps(), ME_A, false)).json()
  assert.deepEqual(headerOf(token), { alg: 'HS256', typ: 'JWT' })
  const c = claimsOf(token)
  assert.deepEqual(Object.keys(c).sort(), ['asn_node', 'asn_scope', 'asn_tenant', 'exp', 'iat', 'role', 'sub'])
  assert.equal(c.role, 'authenticated')
  assert.equal(c.asn_scope, 'presence')
  assert.equal(c.sub, ME_A.id)
  assert.equal(c.asn_node, ME_A.id)
  assert.equal(c.asn_tenant, ME_A.tenant_id)
  assert.equal(c.iat, Math.floor(NOW_MS / 1000))
  assert.equal(c.exp - c.iat, 1800)
  assert.ok(!('nbf' in c))
  assert.equal(parts(token)[2], signedBy(TEST_SECRET, token))
  assert.notEqual(parts(token)[2], signedBy(TEST_SECRET + 'x', token), '換一把秘密簽章就不同')
})

test('不同節點拿到不同的 sub，同帳號的頻道名相同', async () => {
  const a = await (await handlePresenceToken(deps(), ME_A, false)).json()
  const b = await (await handlePresenceToken(deps(), ME_B, false)).json()
  assert.notEqual(claimsOf(a.token).sub, claimsOf(b.token).sub)
  assert.equal(claimsOf(a.token).asn_tenant, claimsOf(b.token).asn_tenant)
  assert.equal(a.topic, b.topic)
})

test('身分只取自節點：處理器不收請求內文，index 的這一段也不讀內文與網址參數', () => {
  assert.equal(handlePresenceToken.length, 3, '處理器只收 deps、節點、是否網頁')
  const src = read(`${FN}/relay/index.ts`)
  const at = src.indexOf('if (action === "presence_token") {')
  assert.ok(at > 0)
  const block = src.slice(at, src.indexOf('\n  }\n', at))
  assert.match(block, /handlePresenceToken\(/)
  for (const bad of ['req.json', 'req.text', 'searchParams', 'raw', 'body']) assert.ok(!block.includes(bad), `不准讀 ${bad}`)
})

test('簽發函式用宣告的帳號與設備代號，不收其他來源', () => {
  const c = presenceClaims(ME_A, NOW_MS)
  assert.equal(c.asn_tenant, ME_A.tenant_id)
  assert.equal(c.asn_node, ME_A.id)
  assert.equal(presenceClaims.length, 2)
})

test('沒有帳號的節點、網頁來的請求：拒絕，不簽、不記限流', async () => {
  let asked = 0
  const limiter = { take: () => { asked++; return true } }
  const noTenant = await handlePresenceToken(deps({ limiter }), { id: ME_A.id, tenant_id: null }, false)
  assert.equal(noTenant.status, 403)
  const web = await handlePresenceToken(deps({ limiter }), ME_A, true)
  assert.equal(web.status, 403)
  assert.deepEqual(await web.json(), { error: 'web_forbidden' })
  assert.equal(asked, 0)
})

test('超過限流：回 429，不簽', async () => {
  const res = await handlePresenceToken(deps({ limiter: { take: () => false } }), ME_A, false)
  assert.equal(res.status, 429)
  assert.deepEqual(await res.json(), { error: 'rate_limited' })
})

test('限流數字與 index 的接法', () => {
  assert.equal(PRESENCE_PER_MINUTE, 6)
  assert.equal(PRESENCE_PER_HOUR, 60)
  assert.match(read(`${FN}/relay/index.ts`), /new TtsLimiter\(PRESENCE_PER_MINUTE, PRESENCE_PER_HOUR\)/)
})

test('log 不含憑證也不含秘密（成功、限流、沒帳號都查）', async () => {
  const { res, lines } = await withLogs(async () => {
    const ok = await handlePresenceToken(deps(), ME_A, false)
    await handlePresenceToken(deps({ limiter: { take: () => false } }), ME_A, false)
    await handlePresenceToken(deps(), { id: ME_A.id, tenant_id: null }, false)
    return ok
  })
  const { token } = await res.json()
  const all = lines.join('\n')
  assert.ok(lines.length >= 3, '三種情況都留一行')
  assert.ok(all.includes(ME_A.id))
  assert.ok(!all.includes(token) && !all.includes(parts(token)[1]) && !all.includes(TEST_SECRET))
})

test('index：沒設秘密的 404 擋在金鑰驗證與資料庫呼叫之前，動作限 POST', () => {
  const src = read(`${FN}/relay/index.ts`)
  const gate = src.indexOf('action === "presence_token" && !presenceEnabled(')
  const auth = src.indexOf('db.rpc("asn_relay_auth"')
  assert.ok(gate > 0 && auth > 0 && gate < auth, '404 要在金鑰驗證前')
  assert.match(src, /if \(action === "presence_token"\) \{\n\s+if \(req\.method !== "POST"\) return json\(405/)
})

test('網頁級別：presence_token 是 D（網頁不提供），在禁止清單、不在放行清單', () => {
  const src = read(`${FN}/_shared/web_session.ts`)
  const denied = src.slice(src.indexOf('export const WEB_DENIED_ACTIONS'), src.indexOf('export const WEB_ACTION_LEVELS'))
  const levels = src.slice(src.indexOf('export const WEB_ACTION_LEVELS'))
  const allowed = src.slice(src.indexOf('export const WEB_ALLOWED_ACTIONS'), src.indexOf('export const DEVICE_WEB_ACTIONS'))
  assert.ok(denied.includes('"presence_token"'))
  assert.ok(!allowed.includes('"presence_token"'))
  const d = levels.slice(levels.indexOf('  D: ['), levels.indexOf('  待定:'))
  assert.ok(d.includes('"presence_token"'))
  assert.equal(levels.split('"presence_token"').length - 1, 1)
})

test('秘密只經參數讀環境，不寫進程式', () => {
  const src = read(`${FN}/_shared/presence_token.ts`)
  assert.ok(!src.includes('Deno.env'))
  assert.ok(!/ASN_PRESENCE_JWT_SECRET\s*[:=]\s*["'][^"']/.test(src))
  assert.equal(typeof signHs256, 'function')
})
