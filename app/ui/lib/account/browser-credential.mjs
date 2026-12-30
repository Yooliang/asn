import { getLocal, setLocal, removeLocal } from '../settings/local-prefs.mjs'
import { sinceMs } from '../core/paced-query.mjs'

export const CREDENTIAL_KEY = 'asnBrowserCredential'
export const IDLE_MAX_MS = 7 * 24 * 60 * 60 * 1000
export const LOGIN_MAX_MS = 14 * 24 * 60 * 60 * 1000
export const TOUCH_EVERY_MS = 60 * 1000
export const RENEW_MARGIN_MS = 60 * 1000
export const REFRESH_LOCK = 'asn-browser-credential-refresh'

const warn = (what, e) => console.warn('[ASN] 瀏覽器憑證' + what, String(e?.message ?? e))

export const expiredReason = (c, now) => (now - c.loginAt >= LOGIN_MAX_MS ? 'login_max' : now - c.lastUsedAt >= IDLE_MAX_MS ? 'idle_max' : '')

function parse(raw) {
  try {
    const c = JSON.parse(raw)
    const ok = c && typeof c.access === 'string' && c.access !== '' && typeof c.refresh === 'string' && [c.expiresAt, c.loginAt, c.lastUsedAt].every(Number.isFinite)
    if (ok) return c
  } catch (e) { warn('格式不對', e) }
  return null
}

function read(storage) {
  const raw = getLocal(CREDENTIAL_KEY, storage)
  if (raw === null) return null
  const c = parse(raw)
  if (!c) removeLocal(CREDENTIAL_KEY, storage)
  return c
}

export function createCredentialStore({ storage = undefined, now = () => Date.now() } = {}) {
  let touched = 0, gone = ''
  return {
    save(tokens, { keepLoginAt = null } = {}) {
      const t = now()
      const c = { access: tokens.access, refresh: tokens.refresh, expiresAt: tokens.expiresAt, loginAt: keepLoginAt ?? t, lastUsedAt: t }
      touched = t
      gone = ''
      return setLocal(CREDENTIAL_KEY, JSON.stringify(c), storage)
    },
    load() {
      const c = read(storage)
      if (!c) return null
      const why = expiredReason(c, now())
      if (why) { gone = why; removeLocal(CREDENTIAL_KEY, storage); return null }
      return c
    },
    touch() {
      const t = now()
      if (sinceMs(touched, t) < TOUCH_EVERY_MS) return
      const c = read(storage)
      if (!c) return
      const why = expiredReason(c, t)
      if (why) { gone = why; removeLocal(CREDENTIAL_KEY, storage); touched = 0; return }
      touched = t
      setLocal(CREDENTIAL_KEY, JSON.stringify({ ...c, lastUsedAt: Math.max(c.lastUsedAt, t) }), storage)
    },
    lapsed(raw = null) {
      const c = raw ? parse(raw) : null
      return c ? expiredReason(c, now()) : gone
    },
    works() {
      if (getLocal(CREDENTIAL_KEY, storage) !== null) return true
      return setLocal(CREDENTIAL_KEY, '', storage) && removeLocal(CREDENTIAL_KEY, storage)
    },
    clear() { touched = 0; return removeLocal(CREDENTIAL_KEY, storage) },
    needsRenew(c = read(storage)) { return !!c && (c.expiresAt - now() <= RENEW_MARGIN_MS || sinceMs(c.lastUsedAt, now()) === Infinity) },
  }
}

export function refreshRequest({ base, anon, refresh }) {
  return {
    url: `${base}/auth/v1/token?grant_type=refresh_token`,
    init: { method: 'POST', headers: { apikey: anon, 'content-type': 'application/json' }, body: JSON.stringify({ refresh_token: refresh }) },
  }
}

const REVOKED = new Set(['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired', 'invalid_grant', 'user_banned', 'user_not_found'])
const isRevoked = (status, body) => status >= 400 && status < 500 && [body?.error_code, body?.code, body?.error].some(c => REVOKED.has(c))

export async function renewCredential({ base, anon, store, fetchFn, locks = globalThis.navigator?.locks, now = () => Date.now(), due = '' }) {
  const run = async () => {
    const c = store.load()
    if (!c) return { ok: false, code: 'signed_out' }
    if (c.access !== due && !store.needsRenew(c)) return { ok: true, access: c.access, renewed: false }
    if (c.refresh === '') { store.clear(); return { ok: false, code: 'signed_out' } }
    const req = refreshRequest({ base, anon, refresh: c.refresh })
    let res
    try { res = await fetchFn(req.url, req.init) } catch (e) { warn('續期連不上', e); return { ok: false, code: 'network' } }
    let body = null
    try { body = await res.json() } catch (e) { warn('續期回覆讀不懂', e) }
    const held = store.load()
    if (held?.refresh !== c.refresh) return held ? { ok: true, access: held.access, renewed: false } : { ok: false, code: 'signed_out' }
    if (res.status === 200 && typeof body?.access_token === 'string' && body.access_token !== '') {
      const seconds = Number.isFinite(body.expires_in) && body.expires_in > 0 ? body.expires_in : 3600
      store.save({ access: body.access_token, refresh: typeof body.refresh_token === 'string' ? body.refresh_token : c.refresh, expiresAt: now() + seconds * 1000 }, { keepLoginAt: c.loginAt })
      return { ok: true, access: body.access_token, renewed: true }
    }
    if (isRevoked(res.status, body)) { store.clear(); return { ok: false, code: 'signed_out' } }
    return { ok: false, code: 'token' }
  }
  return locks?.request ? locks.request(REFRESH_LOCK, run) : run()
}
