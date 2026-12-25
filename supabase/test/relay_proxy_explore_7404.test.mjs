import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../../cloudflare/relay-proxy/worker.js'

const SUPABASE = 'https://etccgmkrosbzpltudlgt.supabase.co'
const ENTRY = 'https://relay.myasn.app'
const CONTENT = '/explore/content.json'
const IMG = '/explore/img/coffee_1-a.webp'

function world({ status = 200, body = '{"rev":3}', headers = { etag: '"r3"', 'cache-control': 'public, max-age=60' } } = {}) {
  const w = { now: 0, sent: [], status, body, headers, store: new Map() }
  const seconds = res => Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1] ?? 0)
  const cache = {
    match: async key => { const e = w.store.get(String(key)); return e && w.now < e.until ? e.res.clone() : undefined },
    put: async (key, res) => { if (w.full) throw new Error('full'); w.store.set(String(key), { until: w.now + seconds(res) * 1000, res }) },
  }
  w.call = async (path, init = {}) => {
    const real = [globalThis.fetch, globalThis.caches]
    globalThis.fetch = async (target, options = {}) => { w.sent.push({ target, headers: options.headers ?? {} }); return new Response(w.body, { status: w.status, headers: w.headers }) }
    globalThis.caches = { default: cache }
    try {
      const res = await worker.fetch(new Request(ENTRY + path, init), {})
      return { status: res.status, body: await res.text(), h: n => res.headers.get(n) }
    } finally { [globalThis.fetch, globalThis.caches] = real }
  }
  return w
}

test('#7404 連續問一百次，後台只被打到一次；過了六十秒才再問；網址後面加東西也繞不過快取', async () => {
  const w = world()
  for (let i = 0; i < 100; i++) assert.deepEqual([(await w.call(`${CONTENT}?x=${i}`)).body], ['{"rev":3}'])
  assert.deepEqual(w.sent.map(s => s.target), [`${SUPABASE}/functions/v1/relay?action=explore_content`])
  w.now = 59_999; await w.call(CONTENT); assert.equal(w.sent.length, 1)
  w.now = 60_000; w.body = '{"rev":4}'; w.headers = { ...w.headers, etag: '"r4"' }
  assert.equal((await w.call(CONTENT)).body, '{"rev":4}')
  assert.equal(w.sent.length, 2)
})

test('#7404 快取寫不進去時，內容和圖照樣給', async t => {
  t.mock.method(console, 'warn', () => {})
  const w = world()
  w.full = true
  for (const path of [CONTENT, IMG]) assert.deepEqual([(await w.call(path)).status, (await w.call(path)).body], [200, '{"rev":3}'], path)
  assert.equal(console.warn.mock.callCount(), 4)
})

test('#7404 內容沒變時不重傳：帶上次的標記回 304、沒有內文；變了就給新的', async () => {
  const w = world()
  assert.equal((await w.call(CONTENT)).h('etag'), '"r3"')
  for (const tag of ['"r3"', 'W/"r3"', '"r1", "r3"']) {
    const r = await w.call(CONTENT, { headers: { 'if-none-match': tag } })
    assert.deepEqual([r.status, r.body, r.h('etag')], [304, '', '"r3"'], tag)
  }
  assert.deepEqual((await w.call(CONTENT, { headers: { 'if-none-match': '"r2"' } })).status, 200)
})

test('#7404 誰都能讀、網頁版跨站讀得到；不留在使用者那邊的快取；只收讀取', async () => {
  const w = world()
  const r = await w.call(CONTENT, { headers: { origin: 'https://app.example' } })
  assert.deepEqual([r.h('access-control-allow-origin'), r.h('access-control-expose-headers'), r.h('cache-control'), r.h('content-type'), r.h('x-content-type-options')], ['*', 'etag', 'no-cache', 'application/json; charset=utf-8', 'nosniff'])
  assert.equal(r.h('access-control-allow-credentials'), null)
  const pre = await w.call(CONTENT, { method: 'OPTIONS', headers: { origin: 'https://app.example', 'access-control-request-headers': 'if-none-match' } })
  assert.deepEqual([pre.status, pre.h('access-control-allow-headers'), pre.h('access-control-allow-methods')], [204, 'if-none-match', 'GET, HEAD'])
  const head = await w.call(CONTENT, { method: 'HEAD' })
  assert.deepEqual([head.status, head.body, head.h('etag')], [200, '', '"r3"'])
  for (const path of [CONTENT, IMG]) assert.equal((await w.call(path, { method: 'POST', body: '{}' })).status, 405, path)
})

test('#7404 轉去後台時不帶金鑰、授權、cookie', async () => {
  const w = world()
  const secret = { authorization: 'Bearer s', apikey: 'k', cookie: 'a=b', 'x-relay-key': 'k', 'x-asn-user': 'u', 'cf-connecting-ip': '203.0.113.7' }
  await w.call(CONTENT, { headers: secret }); await w.call(IMG, { headers: secret })
  assert.deepEqual(w.sent.map(s => Object.keys(s.headers)), [['accept'], []])
})

test('#7404 後台壞掉回 503 而且不記住，好了馬上恢復；沒帶標記的回應當壞掉', async () => {
  const w = world({ status: 500 })
  const r = await w.call(CONTENT)
  assert.deepEqual([r.status, r.h('cache-control'), r.h('access-control-allow-origin')], [503, 'no-store', '*'])
  w.status = 200; w.headers = {}
  assert.equal((await w.call(CONTENT)).status, 503)
  w.headers = { etag: '"r3"' }
  assert.equal((await w.call(CONTENT)).status, 200)
})

test('#7404 圖片：從自己的圖檔區拿、記住一年、型別照副檔名；沒有的回 404 不記住', async () => {
  const w = world({ body: 'IMG', headers: { 'content-type': 'text/html' } })
  for (let i = 0; i < 3; i++) {
    const r = await w.call(IMG)
    assert.deepEqual([r.status, r.body, r.h('content-type'), r.h('cache-control'), r.h('x-content-type-options')], [200, 'IMG', 'image/webp', 'public, max-age=31536000, immutable', 'nosniff'])
  }
  assert.deepEqual(w.sent.map(s => s.target), [`${SUPABASE}/storage/v1/object/public/explore/${IMG.split('/').at(-1)}`])
  const none = world({ status: 400 })
  for (let i = 0; i < 2; i++) assert.deepEqual([(await none.call(IMG)).status], [404])
  assert.equal(none.sent.length, 2)
})

test('#7404 圖片名稱只收格式規定的那幾種，別的路徑照舊進 relay 函式、不碰圖檔區', async () => {
  for (const path of ['/explore/img/../secret.webp', '/explore/img/Abc.webp', '/explore/img/-a.webp', '/explore/img/a.jpg', `/explore/img/${'a'.repeat(62)}.webp`, IMG.replace('.webp', '.svg'), IMG + '/x', '/explore/img/%2e%2e/attachments/a.webp', '/explore/other.json']) {
    const w = world()
    await w.call(path)
    assert.ok(!w.sent.some(s => String(s.target).includes('/storage/')), path)
    assert.equal(w.store.size, 0, path)
  }
})
