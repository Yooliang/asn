import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import worker from '../../../cloudflare/relay-proxy/worker.js'
import {
  handleLinkToken, LINK_ACCOUNT_FN, LINK_PER_HOUR, LINK_PER_MINUTE, LINK_SECRET_ENV, LINK_TOKEN_TTL_SECONDS, LINK_WEB_ENV, linkClaims,
} from '../../../supabase/functions/_shared/link_token.ts'
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from '../../../supabase/functions/_shared/link_internal.ts'
import { LINK_COMMANDS } from '../../../supabase/functions/_shared/link_push.ts'
import { handlePresenceToken, PRESENCE_SECRET_ENV } from '../../../supabase/functions/_shared/presence_token.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const FN = 'supabase/functions'
const SECRET = 'link-test-secret-' + 'k'.repeat(32)
const ME = { id: 'wrk9b2', tenant_id: '0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8' }
const envOf = m => k => m[k]
const OPEN = { take: () => true }
const PUSHES = { [LINK_SECRET_ENV]: SECRET, [LINK_INTERNAL_SECRET_ENV]: 'i'.repeat(40), [LINK_INTERNAL_URL_ENV]: 'https://relay.example.test/link/internal' }
const deps = (over = {}) => ({ env: envOf(PUSHES), now: Date.now, limiter: OPEN, rpc: async () => ({ data: true, error: null }), ...over })
const claimsOf = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))

async function withLogs(fn) {
  const lines = []
  const saved = { ...console }
  for (const k of ['log', 'info', 'warn', 'error']) console[k] = (...a) => lines.push(a.map(String).join(' '))
  try { return { res: await fn(), lines } } finally { Object.assign(console, saved) }
}

test('#6787 沒設機密：動作當作不存在，回 404', async () => {
  for (const env of [envOf({}), envOf({ [LINK_SECRET_ENV]: '' })]) {
    const res = await handleLinkToken(deps({ env, limiter: { take: () => assert.fail('不該碰限流') } }), ME, false)
    assert.equal(res.status, 404)
  }
})

test('#6787 簽出的憑證：帳號與設備取自節點、用途 link、效期不超過 Worker 的上限、不帶角色與主體、不准快取', async () => {
  const res = await handleLinkToken(deps(), ME, false)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const body = await res.json()
  assert.deepEqual(Object.keys(body).sort(), ['expires_in', 'push', 'push_cmds', 'token'])
  assert.equal(body.expires_in, LINK_TOKEN_TTL_SECONDS)
  const c = claimsOf(body.token)
  assert.deepEqual(Object.keys(c).sort(), ['asn_node', 'asn_scope', 'asn_tenant', 'exp', 'iat', 'jti'])
  assert.equal(c.asn_scope, 'link')
  assert.equal(c.asn_tenant, ME.tenant_id)
  assert.equal(c.asn_node, ME.id)
  assert.equal(c.exp - c.iat, LINK_TOKEN_TTL_SECONDS)
  assert.ok(LINK_TOKEN_TTL_SECONDS <= 120)
  const sig = crypto.createHmac('sha256', SECRET).update(body.token.split('.').slice(0, 2).join('.')).digest('base64url')
  assert.equal(body.token.split('.')[2], sig)
})

test('#6187 領憑證時順便說這個帳號推不推下行：電腦帳號開了才發憑證並帶 push，沒開、查不到回 403，查的時候出錯回 503（#8817）；網頁不帶', async () => {
  const ask = async (rpc, over = {}, web = false) => { const { res } = await withLogs(() => handleLinkToken(deps({ env: envOf(PUSHES), rpc, ...over }), ME, web)); const { token, ...rest } = await res.json(); return [res.status, typeof token, rest] }
  const bare = { expires_in: LINK_TOKEN_TTL_SECONDS }
  const asked = []
  assert.deepEqual(await ask(async (fn, args) => { asked.push([fn, args]); return { data: true, error: null } }), [200, 'string', { ...bare, push: true, push_cmds: [...LINK_COMMANDS] }])
  assert.deepEqual(asked, [[LINK_ACCOUNT_FN, { p_node: ME.id }]])
  for (const rpc of [async () => ({ data: false, error: null }), async () => ({ data: null, error: null })]) assert.deepEqual(await ask(rpc), [403, 'undefined', { error: 'link_off' }])
  for (const rpc of [async () => ({ data: null, error: { code: 'x' } }), async () => { throw new Error('壞了') }]) assert.deepEqual(await ask(rpc), [503, 'undefined', { error: 'unavailable' }])
  const web = { env: envOf({ ...PUSHES, [LINK_WEB_ENV]: '1' }) }
  assert.deepEqual(await ask(async () => ({ data: true, error: null }), web, true), [200, 'string', bare])
})

test('#6187 後台沒設好推下行的機密或網址：電腦領不到憑證（403，連旗標都不查），網頁照舊只用門鈴（#8817）', async () => {
  for (const gone of [LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV]) {
    const asked = []
    const over = { env: envOf({ ...PUSHES, [LINK_WEB_ENV]: '1', [gone]: '' }), rpc: async fn => { asked.push(fn); return { data: true, error: null } } }
    const pc = await handleLinkToken(deps(over), ME, false), web = await handleLinkToken(deps(over), ME, true)
    assert.deepEqual([pc.status, (await pc.json()).error, web.status, asked], [403, 'link_off', 403, []], gone)
  }
})

test('#6787 網頁節點與沒有帳號的節點回 403，超過上限回 429，都不簽憑證也不記憑證', async () => {
  const noTenant = await handleLinkToken(deps(), { id: ME.id, tenant_id: null }, false)
  const web = await handleLinkToken(deps(), ME, true)
  const limited = await handleLinkToken(deps({ limiter: { take: () => false } }), ME, false)
  assert.deepEqual([noTenant.status, web.status, limited.status], [403, 403, 429])
  for (const r of [noTenant, web, limited]) assert.equal((await r.json()).token, undefined)
  const ok = await withLogs(() => handleLinkToken(deps(), ME, false))
  const token = (await ok.res.json()).token
  assert.ok(ok.lines.length > 0 && ok.lines.every(l => !l.includes(token) && !l.includes(SECRET)))
  assert.equal(LINK_PER_MINUTE < LINK_PER_HOUR, true)
})

test('#6787 身分只取自節點：請求內容帶別的帳號無效（處理器不讀內容）', () => {
  assert.equal(handleLinkToken.length, 3)
  assert.deepEqual(linkClaims({ id: 'n1', tenant_id: 't1' }, 1_800_000_000_000, 'j1'), { asn_scope: 'link', asn_tenant: 't1', asn_node: 'n1', jti: 'j1', iat: 1_800_000_000, exp: 1_800_000_000 + LINK_TOKEN_TTL_SECONDS })
})

test('#6843 登入有期限的節點：憑證帶上那個期限；沒有期限的節點不多欄位', async () => {
  const ends_at = Math.floor(Date.now() / 1000) + 500
  const claims = async me => claimsOf((await (await handleLinkToken(deps(), me, false)).json()).token)
  assert.equal((await claims({ ...ME, ends_at })).asn_until, ends_at)
  assert.equal('asn_until' in (await claims(ME)), false)
})

async function upgrade(token) {
  const seen = []
  const env = {
    ASN_LINK_ENABLED: '1',
    ASN_LINK_TOKEN_SECRET: SECRET,
    ASN_LINK: { idFromName: n => n, get: id => ({ fetch: async () => { seen.push(id); return new Response(null, { status: 204 }) } }) },
  }
  const res = await worker.fetch(new Request('https://relay.myasn.app/link', { headers: { upgrade: 'websocket', 'sec-websocket-protocol': `asn-link.v1, ${token}` } }), env)
  return { status: res.status, seen }
}

test('#6787 後台簽的憑證 Worker 收得下、物件名是帳號；忙閒憑證與別把機密簽的 Worker 不收', async () => {
  const issued = (await (await handleLinkToken(deps(), ME, false)).json()).token
  assert.deepEqual(await upgrade(issued), { status: 204, seen: [ME.tenant_id] })
  const presence = (await (await handlePresenceToken({ env: envOf({ [PRESENCE_SECRET_ENV]: SECRET }), now: Date.now, limiter: OPEN }, ME, false)).json()).token
  assert.equal((await upgrade(presence)).status, 401)
  const other = (await (await handleLinkToken(deps({ env: envOf({ ...PUSHES, [LINK_SECRET_ENV]: 'z'.repeat(40) }) }), ME, false)).json()).token
  assert.equal((await upgrade(other)).status, 401)
})

test('#6787 用途專屬：link 憑證沒有忙閒頻道要的用途與角色，不能拿去連忙閒頻道', async () => {
  const c = claimsOf((await (await handleLinkToken(deps(), ME, false)).json()).token)
  assert.notEqual(c.asn_scope, 'presence')
  assert.equal(c.role, undefined)
})

test('#6787 index：沒設機密的 404 擋在金鑰驗證與資料庫呼叫之前，動作限 POST，用自己的限流', () => {
  const src = read(`${FN}/relay/index.ts`)
  const gate = src.indexOf('action === "link_token" && !linkEnabled(')
  const auth = src.indexOf('db.rpc("asn_relay_auth"')
  assert.ok(gate > 0 && auth > 0 && gate < auth)
  assert.match(src, /if \(action === "link_token"\) \{\n\s+if \(req\.method !== "POST"\) return json\(405/)
  assert.match(src, /handleLinkToken\(\{ env: \(k\) => Deno\.env\.get\(k\), now: Date\.now, limiter: linkLimiter, rpc: \(fn, args\) => db\.rpc\(fn, args\) \}/)
  assert.match(src, /const linkLimiter = new TtsLimiter\(LINK_PER_MINUTE, LINK_PER_HOUR\)/)
})

test('#6214 網頁級別：link_token 是 B（發出憑證），在放行清單、不在禁止清單，兩邊各只列一次；忙閒憑證照舊不放', () => {
  const src = read(`${FN}/_shared/web_session.ts`)
  const denied = src.slice(src.indexOf('export const WEB_DENIED_ACTIONS'), src.indexOf('export const WEB_ACTION_LEVELS'))
  const levels = src.slice(src.indexOf('export const WEB_ACTION_LEVELS'))
  const allowed = src.slice(src.indexOf('export const WEB_ALLOWED_ACTIONS'), src.indexOf('export const DEVICE_WEB_ACTIONS'))
  assert.ok(!denied.includes('"link_token"') && denied.includes('"presence_token"'))
  assert.equal(allowed.split('"link_token"').length - 1, 1)
  assert.ok(!allowed.includes('"presence_token"'))
  assert.ok(levels.slice(levels.indexOf('  B: ['), levels.indexOf('  C: [')).includes('"link_token"'))
  assert.equal(levels.split('"link_token"').length - 1, 1)
})

test('#6787 機密只經參數讀環境，不寫進程式', () => {
  const src = read(`${FN}/_shared/link_token.ts`)
  assert.ok(!src.includes('Deno.env'))
  assert.ok(!/ASN_LINK_TOKEN_SECRET\s*[:=]\s*["'][^"']/.test(src))
})
