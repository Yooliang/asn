import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../../cloudflare/relay-proxy/worker.js'

const SUPABASE = 'https://etccgmkrosbzpltudlgt.supabase.co'
const ENTRY = 'https://relay.myasn.app'

async function forward(path, init = {}) {
  const real = globalThis.fetch
  let sent = null
  globalThis.fetch = async (target, options) => {
    sent = { target, ...options }
    return new Response('ok')
  }
  try {
    await worker.fetch(new Request(ENTRY + path, init))
  } finally {
    globalThis.fetch = real
  }
  return sent
}

test('#5116 經轉發入口的請求都帶上原本的主機名', async () => {
  for (const [path, init] of [
    ['/?action=whoami', {}],
    ['/auth/v1/token', { method: 'POST' }],
    ['/storage/v1/object/sign/a/b', {}],
    ['/realtime/v1/websocket', { headers: { upgrade: 'websocket' } }],
  ]) {
    const sent = await forward(path, init)
    assert.equal(sent.headers.get('x-asn-entry-host'), 'relay.myasn.app', path)
  }
})

test('#5116 客戶端自己帶的同名標頭會被蓋掉', async () => {
  const sent = await forward('/?action=whoami', { headers: { 'X-ASN-Entry-Host': 'evil.example' } })
  assert.equal(sent.headers.get('x-asn-entry-host'), 'relay.myasn.app')
})

test('Supabase 自己的路徑原樣轉、其餘轉 relay 函式', async () => {
  const cases = [
    ['/', `${SUPABASE}/functions/v1/relay`],
    ['/?action=whoami', `${SUPABASE}/functions/v1/relay?action=whoami`],
    ['/v1/relay?action=whoami', `${SUPABASE}/functions/v1/relay?action=whoami`],
    ['/auth/v1/health', `${SUPABASE}/auth/v1/health`],
    ['/rest/v1/', `${SUPABASE}/rest/v1/`],
    ['/graphql/v1', `${SUPABASE}/graphql/v1`],
    ['/storage/v1/bucket', `${SUPABASE}/storage/v1/bucket`],
    ['/realtime/v1/websocket?vsn=1.0.0', `${SUPABASE}/realtime/v1/websocket?vsn=1.0.0`],
  ]
  for (const [path, target] of cases) assert.equal((await forward(path)).target, target, path)
})

test('路徑怎麼寫都改不掉轉去的主機', async () => {
  for (const path of ['//evil.example/x', '/v1/@evil.example', '/@evil.example', '/auth/v1//evil.example', '/%2F%2Fevil.example']) {
    const target = new URL((await forward(path)).target)
    assert.equal(target.origin, SUPABASE, path)
  }
})

test('內文只隨非 GET／HEAD 的請求轉出去，轉址不代跟', async () => {
  const posted = await forward('/', { method: 'POST', body: '{"action":"whoami"}' })
  assert.equal(await new Response(posted.body).text(), '{"action":"whoami"}')
  assert.equal(posted.method, 'POST')
  assert.equal(posted.redirect, 'manual')
  for (const method of ['GET', 'HEAD']) assert.equal((await forward('/', { method })).body, undefined, method)
})

test('來源位址只認 Cloudflare 給的那一個', async () => {
  const known = await forward('/', { headers: { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' } })
  assert.equal(known.headers.get('x-forwarded-for'), '203.0.113.7')
  const unknown = await forward('/', { headers: { 'x-forwarded-for': '198.51.100.1' } })
  assert.equal(unknown.headers.get('x-forwarded-for'), null)
})
