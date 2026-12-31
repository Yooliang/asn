import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { createRequire } from 'node:module'
import { createLiffLogin, LIFF_AGAIN_REASON, LIFF_SIGNUP_CONSENT_VERSION } from '../../ui/lib/liff/liff-login.mjs'
import { liffRoute, liffStatePath } from '../../ui/lib/liff/liff-route.mjs'

const HOUR = 3_600_000
const REAL = Date.UTC(2026, 11, 25)
const sdkRefuses = () => { throw Object.assign(new Error('Invalid "exp" value in ID_TOKEN'), { code: 'INVALID_ID_TOKEN' }) }
const world = ({ skew = 0, issued = REAL, inClient = true, account = true, first = false, trips } = {}) => {
  const seen = [], moves = []
  let token = ''
  const exp = (issued + HOUR) / 1000
  const reply = (status, body) => ({ ok: status === 200, status, json: async () => body })
  const login = createLiffLogin({
    sdk: { init: async () => { if (first && exp * 1000 < REAL + skew) sdkRefuses() }, isLoggedIn: () => true, isInClient: () => inClient, login: () => { moves.push('login') }, logout() {}, getIDToken: () => 'aaaaaaaa.bbbbbbbb.cccccccc', getDecodedIDToken: () => (first ? null : { exp }) },
    liffId: 'x', base: 'https://relay.example/relay',
    session: { deviceId: () => 'D'.repeat(32), signedIn: () => token !== '', setToken: v => { token = v }, clearToken: () => { token = '' } },
    fetchFn: async (url, init) => {
      const body = JSON.parse(init.body)
      seen.push(body)
      if (exp * 1000 <= REAL) return reply(401, { error: 'unauthorized' })
      if (!account && body.consent !== LIFF_SIGNUP_CONSENT_VERSION) return reply(409, { error: 'signup_consent_required' })
      return reply(200, { access_token: 'tok' })
    },
    now: () => REAL + skew, reload: () => { moves.push('reload') }, land: () => { moves.push('land') }, ...(trips ? { trips } : {}), here: () => 'https://line.example.test/', log: () => {},
  })
  return { login, seen, moves }
}

test('#7842 手機時間快或慢多少都進得去：過不過期由後台說，只登入一次、不跳走', async () => {
  for (const skew of [0, HOUR + 60_000, 24 * HOUR, -24 * HOUR]) for (const inClient of [true, false]) {
    const w = world({ skew, inClient })
    assert.deepEqual(await w.login.boot(), { ok: true }, `差 ${skew / HOUR} 小時`)
    assert.equal(w.seen.length, 1)
    assert.deepEqual(w.moves, [])
  }
})

test('#7842 還沒有帳號、手機時間快：同意後建得起來，不會一直重新載入', async () => {
  const w = world({ skew: 2 * HOUR, account: false })
  assert.deepEqual(await w.login.boot(), { ok: false, reason: 'consent' })
  assert.deepEqual(await w.login.signup(), { ok: true })
  assert.deepEqual(w.moves, [])
})

test('#7842 登入資料真的過期：LINE 裡請他關掉再開；外部瀏覽器重新登入；手機時間慢時不說成無法使用', async () => {
  const issued = REAL - 3 * HOUR
  const at = async (o, act = 'boot') => { const w = world({ issued, ...o }); return [(await w.login[act]()).reason, ...w.moves] }
  assert.deepEqual(await at({}), ['noToken'])
  assert.deepEqual(await at({ inClient: false }), ['redirecting', 'login'])
  assert.deepEqual(await at({ inClient: false, skew: -24 * HOUR }), ['noToken'])
  for (const skew of [0, -24 * HOUR]) for (const act of ['signup', 'renew']) {
    assert.deepEqual(await at({ skew }, act), ['redirecting', 'reload'], act)
    assert.deepEqual(await at({ skew, inClient: false }, act), ['redirecting', 'login'], act)
  }
})

test('#7842 第一次打開：LINE 的元件自己拿手機時間說過期，照樣送後台，進得去、停在原本那個群組；沒帳號的同意後建得起來', async () => {
  for (const skew of [HOUR + 60_000, 24 * HOUR]) for (const inClient of [true, false]) {
    const w = world({ skew, inClient, first: true })
    assert.deepEqual([await w.login.boot(), w.seen.length, w.moves], [{ ok: true }, 1, ['land']], `差 ${skew / HOUR} 小時`)
  }
  const none = world({ skew: 2 * HOUR, account: false, first: true })
  assert.deepEqual(await none.login.boot(), { ok: false, reason: 'consent' })
  assert.deepEqual([await none.login.signup(), none.moves], [{ ok: true }, ['land']])
})

test('#7842 第一次打開但真的過期：LINE 裡請他關掉再開；外部瀏覽器去 LINE 一次，回來還是過期就停下來給「重新登入」', async () => {
  const issued = REAL - 3 * HOUR
  const kept = new Map(), trips = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v) } }
  assert.equal((await world({ issued, first: true }).login.boot()).reason, 'noToken')
  const go = world({ issued, first: true, inClient: false, trips })
  assert.deepEqual([(await go.login.boot()).reason, go.moves], ['redirecting', ['land', 'login']])
  const back = world({ issued, first: true, inClient: false, trips })
  assert.deepEqual([(await back.login.boot()).reason, back.moves], [LIFF_AGAIN_REASON, ['land']])
})

test('#7842 LINE 連結帶的路徑自己接上：停在那個群組或邀請，不會跑到別的網站；預設的 land 真的換網址、拿掉登入資料', async () => {
  for (const [state, path] of [['/c/room_1', '/c/room_1'], ['c/room_1?a=1#b', '/c/room_1'], ['/i/Ab3dEf9hIjKlMn0pQrStUv', '/i/Ab3dEf9hIjKlMn0pQrStUv'], ['//evil.example/x', '/evil.example/x'], ['https://evil.example/r/a', '/https://evil.example/r/a'], ['?a=1', '/']]) {
    assert.equal(liffStatePath(`?liff.state=${encodeURIComponent(state)}`), path, state)
  }
  for (const none of ['', '?a=1', undefined]) assert.equal(liffStatePath(none), null)
  assert.deepEqual(liffRoute(liffStatePath('?liff.state=%2Fc%2Froom_1')), { kind: 'room', id: 'room_1' })
  const had = { location: globalThis.location, history: globalThis.history }, moved = []
  try {
    for (const [search, pathname] of [['?liff.state=%2Fc%2Froom_1', '/'], ['?code=x&state=y', '/c/room_2']]) {
      Object.assign(globalThis, { location: { origin: 'https://line.example.test', pathname, search, hash: '#id_token=t' }, history: { replaceState: (...a) => moved.push(a) } })
      const login = createLiffLogin({
        sdk: { init: async () => sdkRefuses(), isLoggedIn: () => true, isInClient: () => true, getIDToken: () => 'aaaaaaaa.bbbbbbbb.cccccccc' }, liffId: 'x', base: 'https://relay.example/relay', log: () => {},
        session: { deviceId: () => 'D'.repeat(32), signedIn: () => false, setToken() {}, clearToken() {} }, fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ access_token: 'tok' }) }),
      })
      assert.deepEqual(await login.boot(), { ok: true })
    }
    assert.deepEqual(moved, [[null, '', '/c/room_1'], [null, '', '/c/room_2']])
  } finally { Object.assign(globalThis, had) }
})

test('#7842 專案裝的 LINE 元件真的會這樣擋：有效的登入資料，手機快一小時以上就丟 INVALID_ID_TOKEN（換版後代號變了這條會紅）', async t => {
  const enc = v => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')
  const { privateKey, publicKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const jwk = { ...await webcrypto.subtle.exportKey('jwk', publicKey), kid: 'k1', alg: 'ES256' }
  const head = `${enc({ alg: 'ES256', kid: 'k1' })}.${enc({ iss: 'https://access.line.me', aud: 'c1', exp: (REAL + HOUR) / 1000 })}`
  const token = `${head}.${Buffer.from(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, Buffer.from(head))).toString('base64url')}`
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { 'content-type': 'application/json' } }))
  const names = ['window', 'localStorage', 'sessionStorage'], had = names.map(k => Object.getOwnPropertyDescriptor(globalThis, k))
  const set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true })
  set('window', globalThis)
  try {
    const load = createRequire(import.meta.url)
    const shelf = { getItem: k => (k.endsWith(':accessToken') ? '"t"' : null), setItem() {}, removeItem() {} }
    for (const k of ['localStorage', 'sessionStorage']) set(k, shelf)
    load('@liff/store').setConfig({ liffId: 'x' })
    const { verifyIDToken } = load('@liff/verify-id-token')
    t.mock.timers.enable({ apis: ['Date'], now: REAL })
    assert.equal((await verifyIDToken(token, 'c1')).aud, 'c1')
    t.mock.timers.setTime(REAL + HOUR + 60_000)
    await assert.rejects(verifyIDToken(token, 'c1'), e => e.code === 'INVALID_ID_TOKEN' && /exp/.test(e.message))
  } finally { names.forEach((k, i) => (had[i] ? Object.defineProperty(globalThis, k, had[i]) : delete globalThis[k])) }
})
