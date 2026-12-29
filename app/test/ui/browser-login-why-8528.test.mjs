import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startBrowserLogin, finishBrowserLogin } from '../../ui/lib/account/browser-login.mjs'
import { LOGIN_FAILED_TEXT } from '../../ui/lib/web/web-login.mjs'
import { SUSPENDED_TEXT } from '../../ui/lib/notice/plain-errors.mjs'

const BASE = 'https://auth.test'
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v) }, removeItem: k => { m.delete(k) }, size: () => m.size } }

async function back(params, fetchFn = async () => assert.fail('不該換權杖'), withState = true) {
  const storage = memory()
  const url = await startBrowserLogin({ base: BASE, provider: 'github', storage, origin: 'https://w.test', pathname: '/' })
  const q = new URLSearchParams(withState ? new URL(new URL(url).searchParams.get('redirect_to')).search : '')
  for (const [k, v] of Object.entries(params)) q.set(k, v)
  const out = await finishBrowserLogin({ base: BASE, anon: 'k', storage, search: `?${q}`, fetchFn })
  assert.equal(storage.size(), 0)
  return out.code
}

const CASES = [
  [{ error: 'access_denied', error_description: 'The user has denied your application access.' }, 'denied', /取消/],
  [{ error: 'access_denied', error_code: 'access_denied' }, 'denied', /取消/],
  [{ error: 'server_error', error_code: 'unexpected_failure', error_description: 'Error getting user email from external provider' }, 'email', /電子信箱.*換另一種登入方式/],
  [{ error: 'access_denied', error_code: 'provider_email_needs_verification', error_description: 'Unverified email with github' }, 'email', /驗證信箱/],
  [{ error: 'access_denied', error_code: 'email_exists' }, 'email', /驗證信箱/],
  [{ error: 'invalid_request', error_code: 'bad_oauth_state', error_description: 'OAuth state has expired' }, 'expired', /停太久.*再登入一次/],
  [{ error: 'invalid_request', error_code: 'flow_state_expired' }, 'expired', /停太久/],
  [{ error: 'access_denied', error_code: 'user_banned', error_description: 'User is banned' }, 'banned', SUSPENDED_TEXT],
  [{ error: 'server_error', error_code: 'unexpected_failure', error_description: 'Unable to exchange external code' }, 'provider', /回報出錯/],
  [{ error: 'access_denied', error_code: 'signup_disabled' }, 'provider', /回報出錯/],
  [{ error: 'temporarily_unavailable' }, 'provider', /回報出錯/],
  [{}, 'provider', /回報出錯/],
]

test('#8528 網頁登入回來帶著錯誤：只有真的取消才說取消，拿不到信箱、停太久、停用、其他各說各的，還說下一步', async t => {
  const lines = []
  t.mock.method(console, 'warn', (...a) => { lines.push(a.join(' ')) })
  for (const [params, code, text] of CASES) {
    assert.equal(await back(params), code, JSON.stringify(params))
    if (params.error) assert.equal(await back(params, undefined, false), code, `沒帶 state：${JSON.stringify(params)}`)
    if (typeof text === 'string') assert.equal(LOGIN_FAILED_TEXT[code], text)
    else assert.match(LOGIN_FAILED_TEXT[code], text)
    if (code !== 'denied') assert.doesNotMatch(LOGIN_FAILED_TEXT[code], /取消/)
  }
  assert.ok(lines.some(l => l.includes('error_code=bad_oauth_state')))
  assert.doesNotMatch(lines.join('\n'), /Unverified email/)
})

test('#8528 換權杖那一步才說過期或停用：照樣說得出原因；看不懂的照舊', async () => {
  const reply = body => async () => ({ status: 403, json: async () => body })
  for (const [body, code] of [[{ error_code: 'flow_state_expired', msg: 'Flow state has expired' }, 'expired'], [{ error_code: 'flow_state_not_found' }, 'expired'], [{ error_code: 'user_banned' }, 'banned'], [{ error_code: 'bad_code_verifier' }, 'token'], [{ error_code: 5 }, 'token'], [null, 'token']]) {
    assert.equal(await back({ code: 'abc' }, reply(body)), code, JSON.stringify(body))
  }
})
