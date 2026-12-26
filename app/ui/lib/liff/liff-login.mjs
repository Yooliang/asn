import { createLiffShare } from './liff-share.mjs'
import { OFFLINE_TEXT } from '../notice/plain-errors.mjs'
import { WEB_DEVICE_HEADER } from '../web/web-backend.mjs'

export const LIFF_LOGIN_ACTION = 'liff_login'
export const LIFF_PREVIEW_ACTION = 'liff_invite_preview'
export const LIFF_SIGNUP_CONSENT_VERSION = '4409-v1'
const SIGNUP_CONSENT_REQUIRED = 'signup_consent_required'
export const LIFF_CONSENT_REASON = 'consent'
export const LIFF_TEXT = Object.freeze({
  unusable: '無法使用，請聯絡邀請你的人',
  noToken: '讀不到 LINE 的登入資料，請關掉再從 LINE 打開一次',
  busy: 'ASN 現在太忙，請稍後再試一次',
  offline: OFFLINE_TEXT,
  redirecting: 'LINE 要重新登入一次，畫面會自己重新打開',
  consent: '要先同意 ASN 的隱私權政策才能建立帳號，請關掉再從 LINE 打開一次',
})

export const LIFF_RETRY_REASONS = Object.freeze(['busy', 'offline'])
export const canRetry = reason => LIFF_RETRY_REASONS.includes(reason)

const reasonOf = status => (status === 408 || status === 429 || status >= 500 ? 'busy' : status === 0 ? 'offline' : 'unusable')
const SDK_UNKNOWN = 'UNKNOWN'
const initReason = e => (e?.name === 'TypeError' ? 'offline' : e?.code === SDK_UNKNOWN ? 'busy' : reasonOf(Number(e?.code)))

export function createLiffLogin({ sdk, liffId, base, session, fetchFn = (...a) => globalThis.fetch(...a), now = () => Date.now(), reload = () => globalThis.location.reload(), here = () => globalThis.location.origin + globalThis.location.pathname, log = console.warn, share = createLiffShare({ log }) }) {
  let ready = null
  let renewing = null
  let failure = ''
  let held = { who: '', at: -Infinity }
  let turn = 0
  const whoNow = () => share.whoOf(sdk.getIDToken(), session.deviceId())
  const keep = (token, next) => {
    held = next
    turn += 1
    session.setToken(token)
    failure = ''
    share.offer(held.who, () => (session.signedIn() ? { token: session.token(), at: held.at } : null))
  }
  const together = own => share.inTurn(async () => {
    const who = whoNow()
    const got = await share.ask(who, held.at)
    if (!got || whoNow() !== who) return own()
    keep(got.token, { who, at: got.at })
    return { ok: true, shared: true }
  })
  const fail = (why, detail) => {
    failure = why
    log('[ASN]', `LINE 登入沒完成：${detail}`)
    return { ok: false, reason: why }
  }
  const previewFail = (why, detail) => {
    log('[ASN]', `看邀請沒完成：${detail}`)
    return { ok: false, reason: why }
  }
  const tokenFresh = () => {
    const exp = Number(sdk.getDecodedIDToken?.()?.exp)
    return !Number.isFinite(exp) || exp * 1000 > now()
  }
  const relogin = () => {
    if (sdk.isInClient?.()) reload()
    else sdk.login({ redirectUri: here() })
    return { ok: false, reason: 'redirecting' }
  }
  const post = async (action, body) => {
    try {
      return await fetchFn(`${base.replace(/\/+$/, '')}?action=${action}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [WEB_DEVICE_HEADER]: session.deviceId() },
        body: JSON.stringify(body),
      })
    } catch (e) {
      return { offline: e?.name ?? 'Error' }
    }
  }
  const jsonOf = async (res, what) => {
    try { return await res.json() } catch (e) { log('[ASN]', `${what}的回應不是 JSON：${String(e?.message ?? e)}`); return null }
  }
  const refused = () => (sdk.isInClient?.() || tokenFresh() ? fail('noToken', '後台說 ID token 無效') : relogin())
  async function exchange({ consent = false, onRefused = refused } = {}) {
    const idToken = sdk.getIDToken()
    if (typeof idToken !== 'string' || !idToken) return fail('noToken', '沒有 ID token')
    const res = await post(LIFF_LOGIN_ACTION, consent ? { id_token: idToken, consent: LIFF_SIGNUP_CONSENT_VERSION } : { id_token: idToken })
    if (res.offline) return fail('offline', `連不上 ${res.offline}`)
    const body = await jsonOf(res, 'LINE 登入')
    if (!res.ok && res.status === 409 && body?.error === SIGNUP_CONSENT_REQUIRED) {
      log('[ASN]', 'LINE 登入：還沒有 ASN 帳號，要先同意才建立')
      return { ok: false, reason: LIFF_CONSENT_REASON }
    }
    if (res.status === 401) return onRefused()
    if (!res.ok) return fail(reasonOf(res.status), `${res.status} ${typeof body?.error === 'string' ? body.error : ''}`.trim())
    if (body === null) return fail('offline', '回應沒有讀完')
    if (typeof body?.access_token !== 'string' || !body.access_token) return fail('unusable', '回應沒有憑證')
    keep(body.access_token, { who: share.whoOf(idToken, session.deviceId()), at: now() })
    return { ok: true }
  }
  async function bootOnce() {
    try { await sdk.init({ liffId }) } catch (e) { return fail(initReason(e), `初始化失敗 ${String(e?.message ?? e)}`) }
    if (!sdk.isLoggedIn()) {
      sdk.login({ redirectUri: here() })
      return { ok: false, reason: 'redirecting' }
    }
    return together(() => exchange())
  }
  async function renewOnce() {
    session.clearToken()
    if (held.who && whoNow() !== held.who) {
      reload()
      return { ok: false, reason: 'redirecting' }
    }
    return together(() => (tokenFresh() ? exchange({ onRefused: relogin }) : relogin()))
  }
  const signup = () => together(() => exchange({ consent: true, onRefused: relogin }))
  async function invitePreview(code) {
    const res = await post(LIFF_PREVIEW_ACTION, { code })
    if (res.offline) return previewFail('offline', `連不上 ${res.offline}`)
    const body = await jsonOf(res, '看邀請')
    if (!res.ok || typeof body?.valid !== 'boolean') return previewFail(!res.ok ? reasonOf(res.status) : body === null ? 'offline' : 'unusable', `${res.status} ${typeof body?.error === 'string' ? body.error : ''}`.trim())
    const name = v => (typeof v === 'string' && v ? v : '')
    return { ok: true, valid: body.valid, inviter: name(body.inviter_name), room: name(body.room_name) }
  }
  return {
    boot: () => (ready ??= bootOnce()),
    turn: () => turn,
    renew(used = turn) {
      if (used !== turn && session.signedIn()) return Promise.resolve({ ok: true, shared: true })
      renewing ??= renewOnce().finally(() => { renewing = null })
      return renewing
    },
    signup,
    invitePreview,
    failure: () => failure,
    signedIn: () => session.signedIn(),
  }
}
