export const BROWSER_LOGIN_PROVIDERS = Object.freeze(['google', 'github'])
export const BROWSER_LOGIN_STASH = 'asnBrowserLogin'

const b64u = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const rand = (n, random) => b64u(random.getRandomValues(new Uint8Array(n)))

export const newVerifier = (random = globalThis.crypto) => rand(32, random)
export const newState = (random = globalThis.crypto) => rand(16, random)

export async function challengeOf(verifier, subtle = globalThis.crypto.subtle) {
  return b64u(new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
}

export const returnUrl = (origin, pathname, state) => `${origin}${pathname}?state=${state}`

export function buildAuthorizeUrl({ base, provider, state, challenge, redirect }) {
  if (!BROWSER_LOGIN_PROVIDERS.includes(provider)) return null
  return `${base}/auth/v1/authorize?provider=${provider}&redirect_to=${encodeURIComponent(redirect)}&code_challenge=${challenge}&code_challenge_method=s256`
}

export function buildTokenRequest({ base, anon, authCode, verifier }) {
  return {
    url: `${base}/auth/v1/token?grant_type=pkce`,
    init: { method: 'POST', headers: { apikey: anon, 'content-type': 'application/json' }, body: JSON.stringify({ auth_code: authCode, code_verifier: verifier }) },
  }
}

export function tokensFromReply(status, body, now = Date.now()) {
  const access = body?.access_token
  if (status !== 200 || typeof access !== 'string' || access === '') return null
  const refresh = typeof body.refresh_token === 'string' ? body.refresh_token : ''
  const seconds = Number.isFinite(body.expires_in) && body.expires_in > 0 ? body.expires_in : 3600
  return { access, refresh, expiresAt: now + seconds * 1000 }
}

function same(a, b) {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

const warn = (what, e) => console.warn('[ASN] 瀏覽器登入' + what, String(e?.message ?? e))

function readStash(storage) {
  let raw = null
  try { raw = storage.getItem(BROWSER_LOGIN_STASH) } catch (e) { warn('暫存讀不到', e) }
  try { const v = JSON.parse(raw); return v && typeof v.v === 'string' && typeof v.s === 'string' ? v : null } catch (e) { warn('暫存格式不對', e); return null }
}

function dropStash(storage) {
  try { storage.removeItem(BROWSER_LOGIN_STASH) } catch (e) { warn('暫存刪不掉', e) }
}

export const LOGIN_CANNOT_STORE = '這個瀏覽器沒辦法存網站資料，登入不了。請在瀏覽器的設定允許 Cookie 和網站資料，或清出一些空間，再登入一次'

export async function startBrowserLogin({ base, provider, storage, origin, pathname, random = globalThis.crypto, subtle = globalThis.crypto.subtle }) {
  const verifier = newVerifier(random)
  const state = newState(random)
  const url = buildAuthorizeUrl({ base, provider, state, challenge: await challengeOf(verifier, subtle), redirect: returnUrl(origin, pathname, state) })
  if (!url) return null
  try { storage.setItem(BROWSER_LOGIN_STASH, JSON.stringify({ v: verifier, s: state })) } catch (e) { warn('暫存存不進去', e); throw new Error(LOGIN_CANNOT_STORE) }
  return url
}

const FAILED = [
  ['denied', (error, code) => error === 'access_denied' && (code === '' || code === 'access_denied')],
  ['banned', (_, code) => code === 'user_banned'],
  ['email', (_, code, why) => ['provider_email_needs_verification', 'email_exists'].includes(code) || (code === 'unexpected_failure' && /\bemail\b/i.test(why))],
  ['expired', (_, code) => ['bad_oauth_state', 'flow_state_expired', 'flow_state_not_found'].includes(code)],
]
const failedCode = ({ error, code, why }, other) => {
  const [e, c, w] = [error, code, why].map(v => (typeof v === 'string' ? v : ''))
  return FAILED.find(([, is]) => is(e, c, w))?.[0] ?? other
}

export async function finishBrowserLogin({ base, anon, storage, search, fetchFn, now = Date.now() }) {
  const params = new URLSearchParams(search)
  const state = params.get('state') || ''
  const authCode = params.get('code') || ''
  if (state === '' && authCode === '' && !params.has('error')) return { ok: false, code: 'none' }
  const failed = () => {
    const said = { error: params.get('error'), code: params.get('error_code'), why: params.get('error_description') }
    warn('', `error=${said.error} error_code=${said.code}`)
    return failedCode(said, 'provider')
  }
  if (state === '' && params.has('error')) { dropStash(storage); return { ok: false, code: failed() } }
  const stash = readStash(storage)
  const refused = !stash || state === '' || !same(stash.s, state) ? 'state' : authCode === '' ? failed() : ''
  if (refused) { dropStash(storage); return { ok: false, code: refused } }
  const req = buildTokenRequest({ base, anon, authCode, verifier: stash.v })
  let res
  try { res = await fetchFn(req.url, req.init) } catch (e) { warn('換權杖連不上', e); return { ok: false, code: 'network' } }
  dropStash(storage)
  let body = null
  try { body = await res.json() } catch (e) { warn('換權杖回覆讀不懂', e) }
  const tokens = tokensFromReply(res.status, body, now)
  if (tokens) return { ok: true, ...tokens }
  return { ok: false, code: failedCode({ code: body?.error_code, why: body?.msg }, 'token') }
}
