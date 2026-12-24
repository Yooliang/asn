import test from 'node:test'
import assert from 'node:assert/strict'
import * as C from '../../ui/lib/account/browser-credential.mjs'

const DAY = 24 * 60 * 60 * 1000
const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), has: k => m.has(k) } }
const clock = start => { let t = start; return { now: () => t, set: v => { t = v }, add: v => { t += v } } }
const tokens = (extra = {}) => ({ access: 'AT', refresh: 'RT', expiresAt: 3600 * 1000, ...extra })
const mutex = () => { let tail = Promise.resolve(); return { request: (_n, fn) => { const r = tail.then(fn); tail = r.then(() => {}, () => {}); return r } } }
const tokenReply = (status, body) => async () => ({ status, json: async () => body })

test('#4400 存起來關掉分頁再開還在：重讀得到同一份', () => {
  const storage = memory(), k = clock(1000)
  const a = C.createCredentialStore({ storage, now: k.now })
  assert.equal(a.save(tokens()), true)
  const b = C.createCredentialStore({ storage, now: k.now })
  assert.deepEqual(b.load(), { access: 'AT', refresh: 'RT', expiresAt: 3600000, loginAt: 1000, lastUsedAt: 1000 })
})

test('#4400 閒置超過 7 天或登入超過 14 天就清掉當未登入，沒超過就留著', () => {
  const storage = memory(), k = clock(0)
  const s = C.createCredentialStore({ storage, now: k.now })
  s.save(tokens())
  k.set(C.IDLE_MAX_MS - 1); assert.ok(s.load())
  k.set(C.IDLE_MAX_MS); assert.equal(s.load(), null)
  assert.equal(storage.has(C.CREDENTIAL_KEY), false)
  k.set(0); s.save(tokens())
  for (let d = 1; d < 14; d++) { k.set(d * DAY - 1000); s.touch(); k.add(1000); s.touch(); assert.ok(s.load(), `第 ${d} 天`) }
  k.set(14 * DAY - 1000); s.touch(); assert.ok(s.load())
  k.set(14 * DAY); assert.equal(s.load(), null)
  assert.equal(storage.has(C.CREDENTIAL_KEY), false)
})

test('#4400 使用會把閒置時間往後推，一分鐘內不重複寫入；續期保留原本的登入時間', () => {
  const storage = memory(), k = clock(0)
  const s = C.createCredentialStore({ storage, now: k.now })
  s.save(tokens())
  k.set(30 * 1000); s.touch()
  assert.equal(JSON.parse(storage.getItem(C.CREDENTIAL_KEY)).lastUsedAt, 0)
  k.set(61 * 1000); s.touch()
  assert.equal(JSON.parse(storage.getItem(C.CREDENTIAL_KEY)).lastUsedAt, 61000)
  s.save(tokens({ access: 'AT2' }), { keepLoginAt: 0 })
  assert.equal(JSON.parse(storage.getItem(C.CREDENTIAL_KEY)).loginAt, 0)
})

test('#4400 放了超過期限的分頁，第一次點下去先 touch 也不能把過期的憑證續命：load 回未登入、存放處清掉', () => {
  for (const [warm, at] of [[false, C.IDLE_MAX_MS + 1000], [true, C.LOGIN_MAX_MS + 1000]]) {
    const storage = memory(), k = clock(0)
    const s = C.createCredentialStore({ storage, now: k.now })
    s.save(tokens({ access: 'a1' }))
    if (warm) { for (let d = 1; d <= 13; d++) { k.set(d * DAY); s.touch() } }
    k.set(at)
    s.touch()
    assert.equal(storage.has(C.CREDENTIAL_KEY), false, String(warm))
    assert.equal(s.load(), null, String(warm))
  }
})

test('#4400 登出清掉；格式壞掉的存檔當未登入並清掉', () => {
  const storage = memory(), k = clock(0)
  const s = C.createCredentialStore({ storage, now: k.now })
  s.save(tokens()); s.clear()
  assert.equal(s.load(), null); assert.equal(storage.has(C.CREDENTIAL_KEY), false)
  for (const bad of ['not json', '{}', JSON.stringify({ access: '', refresh: '', expiresAt: 1, loginAt: 1, lastUsedAt: 1 }), JSON.stringify({ access: 'a', refresh: 'r', expiresAt: 'x', loginAt: 1, lastUsedAt: 1 })]) {
    storage.setItem(C.CREDENTIAL_KEY, bad)
    assert.equal(s.load(), null, bad)
    assert.equal(storage.has(C.CREDENTIAL_KEY), false, bad)
  }
})

test('#4400 兩個分頁同時續期：只打一次後台，第二個拿到第一個換好的新憑證，不會把登入作廢', async () => {
  const storage = memory(), k = clock(0), locks = mutex()
  const store = C.createCredentialStore({ storage, now: k.now })
  store.save(tokens({ expiresAt: 10 * 1000 }))
  k.set(5 * 1000)
  let calls = 0
  const fetchFn = async (_u, init) => {
    calls += 1
    assert.equal(JSON.parse(init.body).refresh_token, 'RT')
    await new Promise(r => setTimeout(r, 5))
    return { status: 200, json: async () => ({ access_token: 'AT2', refresh_token: 'RT2', expires_in: 3600 }) }
  }
  const args = { base: 'https://relay.example.test', anon: 'anon', store, fetchFn, locks, now: k.now }
  const [a, b] = await Promise.all([C.renewCredential(args), C.renewCredential(args)])
  assert.equal(calls, 1)
  assert.deepEqual([a.access, b.access], ['AT2', 'AT2'])
  assert.deepEqual([a.renewed, b.renewed], [true, false])
  assert.equal(store.load().refresh, 'RT2')
  assert.equal(store.load().loginAt, 0)
})

test('#4400 續期被後台拒絕就清掉登入；連不上不清、等下次再試；還沒到期不打後台', async () => {
  const run = async (fetchFn, { expiresAt = 1000 } = {}) => {
    const storage = memory(), k = clock(500)
    const store = C.createCredentialStore({ storage, now: k.now })
    store.save(tokens({ expiresAt }))
    let calls = 0
    const out = await C.renewCredential({ base: 'https://r.example.test', anon: 'a', store, fetchFn: async (...x) => { calls += 1; return fetchFn(...x) }, locks: mutex(), now: k.now })
    return { out, calls, kept: storage.has(C.CREDENTIAL_KEY) }
  }
  for (const status of [400, 401, 403]) assert.deepEqual(await run(tokenReply(status, { error: 'invalid_grant' })), { out: { ok: false, code: 'signed_out' }, calls: 1, kept: false })
  assert.deepEqual(await run(async () => { throw new Error('offline') }), { out: { ok: false, code: 'network' }, calls: 1, kept: true })
  assert.deepEqual(await run(tokenReply(500, {})), { out: { ok: false, code: 'token' }, calls: 1, kept: true })
  assert.deepEqual(await run(tokenReply(200, {}), { expiresAt: 10 * 60 * 1000 }), { out: { ok: true, access: 'AT', renewed: false }, calls: 0, kept: true })
})

test('#4400 沒登入就續期：直接回未登入、不打後台', async () => {
  const store = C.createCredentialStore({ storage: memory(), now: () => 0 })
  let calls = 0
  const out = await C.renewCredential({ base: 'b', anon: 'a', store, fetchFn: async () => { calls += 1 }, locks: mutex() })
  assert.deepEqual(out, { ok: false, code: 'signed_out' }); assert.equal(calls, 0)
})
