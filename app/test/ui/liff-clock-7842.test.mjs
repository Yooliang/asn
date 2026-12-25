import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLiffLogin, LIFF_SIGNUP_CONSENT_VERSION } from '../../ui/lib/liff/liff-login.mjs'

const HOUR = 3_600_000
const REAL = Date.UTC(2026, 11, 25)
const world = ({ skew = 0, issued = REAL, inClient = true, account = true } = {}) => {
  const seen = [], moves = []
  let token = ''
  const exp = (issued + HOUR) / 1000
  const reply = (status, body) => ({ ok: status === 200, status, json: async () => body })
  const login = createLiffLogin({
    sdk: { init: async () => {}, isLoggedIn: () => true, isInClient: () => inClient, login: () => { moves.push('login') }, getIDToken: () => 'aaaaaaaa.bbbbbbbb.cccccccc', getDecodedIDToken: () => ({ exp }) },
    liffId: 'x', base: 'https://relay.example/relay',
    session: { deviceId: () => 'D'.repeat(32), signedIn: () => token !== '', setToken: v => { token = v }, clearToken: () => { token = '' } },
    fetchFn: async (url, init) => {
      const body = JSON.parse(init.body)
      seen.push(body)
      if (exp * 1000 <= REAL) return reply(401, { error: 'unauthorized' })
      if (!account && body.consent !== LIFF_SIGNUP_CONSENT_VERSION) return reply(409, { error: 'signup_consent_required' })
      return reply(200, { access_token: 'tok' })
    },
    now: () => REAL + skew, reload: () => { moves.push('reload') }, log: () => {},
  })
  return { login, seen, moves }
}

test('#7842 手機時間快或慢多少都進得去：過不過期由後台說，只登入一次、不跳走', async () => {
  for (const skew of [0, HOUR + 60_000, 24 * HOUR, -24 * HOUR]) for (const inClient of [true, false]) {
    const w = world({ skew, inClient })
    assert.deepEqual(await w.login.boot(), { ok: true }, `差 ${skew / HOUR} 小時`)
    assert.equal(w.seen.length, 1)
    assert.deepEqual(await w.login.renew(), { ok: true }, '開著的時候重新換證也不看手機時間')
    assert.deepEqual([w.seen.length, w.moves], [2, []])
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
