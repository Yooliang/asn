import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import worker from '../../cloudflare/relay-proxy/worker.js'

const SUPABASE = 'https://etccgmkrosbzpltudlgt.supabase.co'
const ENTRY = 'https://relay.myasn.app'

async function forward(path, init = {}, env) {
  const real = globalThis.fetch
  let sent = null
  globalThis.fetch = async (target, options) => {
    sent = { target, ...options }
    return new Response('ok')
  }
  try {
    await worker.fetch(new Request(ENTRY + path, init), env)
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

const SITE = 'https://myasn.app'
const SITE_PATHS = ['/skill/asn-cloud-agent.md', '/skill/version.json', '/link/config.mjs']

test('#5117 技能文件、版本檔、公開設定轉給官網同路徑', async () => {
  for (const path of SITE_PATHS) {
    assert.equal((await forward(path)).target, SITE + path, path)
    assert.equal((await forward(path + '?v=26&x=1')).target, SITE + path + '?v=26&x=1', path)
    assert.equal((await forward(path, { method: 'HEAD' })).method, 'HEAD', path)
  }
})

test('#5117 轉給官網時不帶金鑰、授權、cookie 與內部標頭', async () => {
  const secret = {
    authorization: 'Bearer secret',
    apikey: 'anon-key',
    'x-api-key': 'k',
    cookie: 'a=b',
    'x-asn-entry-host': 'evil.example',
    'x-forwarded-for': '198.51.100.1',
    'cf-connecting-ip': '203.0.113.7',
    accept: 'text/markdown',
    'if-none-match': '"abc"',
  }
  for (const path of SITE_PATHS) {
    const sent = await forward(path, { headers: secret })
    const names = [...sent.headers.keys()]
    for (const bad of ['authorization', 'apikey', 'x-api-key', 'cookie', 'x-asn-entry-host', 'x-forwarded-for', 'cf-connecting-ip']) {
      assert.ok(!names.includes(bad), `${path} ${bad}`)
    }
    assert.equal(sent.headers.get('accept'), 'text/markdown', path)
    assert.equal(sent.headers.get('if-none-match'), '"abc"', path)
    assert.equal(sent.redirect, 'manual', path)
  }
})

test('#5117 官網路徑只收 GET 與 HEAD，其餘回 405 且不轉出去', async () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    for (const path of SITE_PATHS) {
      const real = globalThis.fetch
      let called = false
      globalThis.fetch = async () => {
        called = true
        return new Response('ok')
      }
      let res
      try {
        res = await worker.fetch(new Request(ENTRY + path, { method, body: 'x' }))
      } finally {
        globalThis.fetch = real
      }
      assert.equal(res.status, 405, `${method} ${path}`)
      assert.equal(res.headers.get('allow'), 'GET, HEAD')
      assert.equal(called, false, `${method} ${path}`)
    }
  }
})

test('#5117 官網回應的狀態與標頭原樣回', async () => {
  const real = globalThis.fetch
  globalThis.fetch = async () => new Response('x', { status: 203, headers: { 'cache-control': 'public, max-age=60', etag: '"abc"' } })
  try {
    const res = await worker.fetch(new Request(ENTRY + '/skill/version.json'))
    assert.equal(res.status, 203)
    assert.equal(res.headers.get('cache-control'), 'public, max-age=60')
    assert.equal(res.headers.get('etag'), '"abc"')
  } finally {
    globalThis.fetch = real
  }
})

test('#5117 官網路徑怎麼寫都改不掉轉去的主機，也不會外溢到別的路徑', async () => {
  for (const base of SITE_PATHS) {
    for (const path of [base + '?//evil.example', base + '?@evil.example', '//evil.example' + base, '/%2F%2Fevil.example' + base, base + '/../../x']) {
      const target = new URL((await forward(path)).target)
      assert.ok(target.origin === SITE || target.origin === SUPABASE, path)
      if (target.origin === SITE) assert.ok(SITE_PATHS.includes(target.pathname), path)
    }
  }
  for (const path of ['/skill/', '/skill/other.md', '/skill/asn-cloud-agent.md/x', '/link/', '/link/config.mjs/x', '/link/other.mjs', '/skill/%2e%2e/x']) {
    assert.equal(new URL((await forward(path)).target).origin, SUPABASE, path)
  }
})

test('#5117 加了官網路徑後既有路徑的去向不變', async () => {
  const cases = [
    ['/?action=whoami', `${SUPABASE}/functions/v1/relay?action=whoami`],
    ['/skill', `${SUPABASE}/functions/v1/relay/skill`],
    ['/auth/v1/health', `${SUPABASE}/auth/v1/health`],
    ['/realtime/v1/websocket?vsn=1.0.0', `${SUPABASE}/realtime/v1/websocket?vsn=1.0.0`],
  ]
  for (const [path, target] of cases) {
    const sent = await forward(path, { headers: { authorization: 'Bearer k' } })
    assert.equal(sent.target, target, path)
    assert.equal(sent.headers.get('authorization'), 'Bearer k', path)
    assert.equal(sent.headers.get('x-asn-entry-host'), 'relay.myasn.app', path)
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

const KEY = 'k'.repeat(32)

test('設了轉發金鑰時，連線來源與金鑰一起帶給後台，同名標頭以轉發入口設的為準', async () => {
  const sent = await forward('/?action=whoami', {
    headers: { 'cf-connecting-ip': '203.0.113.7', 'x-asn-client-ip': '198.51.100.1', 'x-asn-proxy-key': 'other' },
  }, { ASN_PROXY_KEY: KEY })
  assert.equal(sent.headers.get('x-asn-client-ip'), '203.0.113.7')
  assert.equal(sent.headers.get('x-asn-proxy-key'), KEY)
})

test('沒設轉發金鑰時，兩個標頭都不送', async () => {
  const init = { headers: { 'cf-connecting-ip': '203.0.113.7', 'x-asn-client-ip': '198.51.100.1', 'x-asn-proxy-key': 'other' } }
  for (const env of [undefined, {}, { ASN_PROXY_KEY: '' }]) {
    const sent = await forward('/?action=whoami', init, env)
    assert.equal(sent.headers.get('x-asn-client-ip'), null)
    assert.equal(sent.headers.get('x-asn-proxy-key'), null)
  }
})

test('設了轉發金鑰但沒有連線來源時，兩個標頭都不送', async () => {
  const sent = await forward('/?action=whoami', { headers: { 'x-asn-client-ip': '198.51.100.1' } }, { ASN_PROXY_KEY: KEY })
  assert.equal(sent.headers.get('x-asn-client-ip'), null)
  assert.equal(sent.headers.get('x-asn-proxy-key'), null)
})

test('只有轉給後台函式的請求帶轉發金鑰，後台自己的路徑不帶', async () => {
  const init = { headers: { 'cf-connecting-ip': '203.0.113.7' } }
  for (const path of ['/auth/v1/token', '/rest/v1/t', '/storage/v1/object/sign/a/b', '/realtime/v1/websocket', '/graphql/v1']) {
    const sent = await forward(path, init, { ASN_PROXY_KEY: KEY })
    assert.equal(sent.headers.get('x-asn-client-ip'), null, path)
    assert.equal(sent.headers.get('x-asn-proxy-key'), null, path)
  }
  const fn = await forward('/?action=whoami', init, { ASN_PROXY_KEY: KEY })
  assert.equal(fn.headers.get('x-asn-proxy-key'), KEY)
})

test('三處限流都走同一個取址函式，入口檔不自己讀位址標頭', () => {
  const src = fs.readFileSync(new URL('../functions/relay/index.ts', import.meta.url), 'utf8')
  assert.equal(src.split('clientIp(req.headers, Deno.env.get("ASN_PROXY_KEY"))').length - 1, 3)
  assert.equal(/x-forwarded-for/i.test(src), false)
})
