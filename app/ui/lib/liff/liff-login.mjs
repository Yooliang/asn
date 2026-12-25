import { WEB_DEVICE_HEADER } from '../web/web-backend.mjs'
import { sessionStore } from '../settings/local-prefs.mjs'

export const LIFF_LOGIN_ACTION = 'liff_login'
export const LIFF_PREVIEW_ACTION = 'liff_invite_preview'
export const LIFF_SIGNUP_CONSENT_VERSION = '4409-v1'
const SIGNUP_CONSENT_REQUIRED = 'signup_consent_required'
export const LIFF_CONSENT_REASON = 'consent'
export const LIFF_AGAIN_REASON = 'again'
export const LIFF_TRIP_KEY = 'asnLiffLoginAt'
export const LIFF_TRIP_MS = 120_000
export const LIFF_TEXT = Object.freeze({
  unusable: '無法使用，請聯絡邀請你的人',
  noToken: '讀不到 LINE 的登入資料，請關掉再從 LINE 打開一次',
  busy: 'ASN 現在太忙，請稍後再從 LINE 打開一次',
  offline: '連不上 ASN，請檢查網路後再從 LINE 打開一次',
  redirecting: 'LINE 要重新登入一次，畫面會自己重新打開',
  consent: '要先同意 ASN 的隱私權政策才能建立帳號，請關掉再從 LINE 打開一次',
  again: '已經去過 LINE 登入，回來還是沒登入成功。請按「重新登入」再試一次，還是不行就檢查這台的日期和時間',
})

const reasonOf = status => (status === 429 || status === 503 ? 'busy' : status === 0 ? 'offline' : 'unusable')

export function createLiffLogin({ sdk, liffId, base, session, fetchFn = (...a) => globalThis.fetch(...a), now = () => Date.now(), reload = () => globalThis.location.reload(), here = () => globalThis.location.origin + globalThis.location.pathname, trips = sessionStore(), log = console.warn }) {
  let ready = null
  let renewing = null
  let failure = ''
  const fail = (why, detail) => {
    failure = why
    log('[ASN]', `LINE 登入沒完成：${detail}`)
    return { ok: false, reason: why }
  }
  const previewFail = (why, detail) => {
    log('[ASN]', `看邀請沒完成：${detail}`)
    return { ok: false, reason: why }
  }
  const tripFail = (what, e) => log('[ASN]', `去過 LINE 登入的時間${what}：${String(e?.message ?? e)}`)
  const readTrip = () => {
    try { return Number(trips?.getItem(LIFF_TRIP_KEY) ?? NaN) } catch (e) { tripFail('讀不到', e); return NaN }
  }
  const noteTrip = at => {
    try { trips?.setItem(LIFF_TRIP_KEY, String(at)) } catch (e) { tripFail('存不進去', e) }
  }
  let lastTrip = readTrip()
  const cameBack = () => now() >= lastTrip && now() - lastTrip < LIFF_TRIP_MS
  const again = () => {
    noteTrip(now())
    if (sdk.isLoggedIn()) sdk.logout()
    sdk.login({ redirectUri: here() })
    return { ok: false, reason: 'redirecting' }
  }
  const arrived = () => {
    if (!cameBack()) return
    lastTrip = NaN
    noteTrip('')
  }
  const goLine = () => (cameBack() ? fail(LIFF_AGAIN_REASON, '剛去過 LINE，回來還是沒有登入') : again())
  const tokenFresh = () => {
    if (!sdk.isInClient?.() && !sdk.isLoggedIn()) return false
    const exp = Number(sdk.getDecodedIDToken?.()?.exp)
    return !Number.isFinite(exp) || exp * 1000 > now()
  }
  const relogin = () => {
    if (!sdk.isInClient?.()) return goLine()
    reload()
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
  async function exchange(consent = false) {
    const idToken = sdk.getIDToken()
    if (typeof idToken !== 'string' || !idToken) return fail('noToken', '沒有 ID token')
    const res = await post(LIFF_LOGIN_ACTION, consent ? { id_token: idToken, consent: LIFF_SIGNUP_CONSENT_VERSION } : { id_token: idToken })
    if (res.offline) return fail('offline', `連不上 ${res.offline}`)
    const body = await jsonOf(res, 'LINE 登入')
    if (!res.ok && res.status === 409 && body?.error === SIGNUP_CONSENT_REQUIRED) {
      log('[ASN]', 'LINE 登入：還沒有 ASN 帳號，要先同意才建立')
      return { ok: false, reason: LIFF_CONSENT_REASON }
    }
    if (!res.ok) return fail(reasonOf(res.status), `${res.status} ${typeof body?.error === 'string' ? body.error : ''}`.trim())
    if (typeof body?.access_token !== 'string' || !body.access_token) return fail('unusable', '回應沒有憑證')
    session.setToken(body.access_token)
    failure = ''
    arrived()
    return { ok: true }
  }
  async function bootOnce() {
    try { await sdk.init({ liffId }) } catch (e) { return fail(cameBack() ? LIFF_AGAIN_REASON : 'unusable', `初始化失敗 ${String(e?.message ?? e)}`) }
    if (!sdk.isLoggedIn()) return goLine()
    if (!tokenFresh()) return sdk.isInClient?.() ? fail('noToken', 'LINE 給的 ID token 已過期') : relogin()
    return exchange()
  }
  async function renewOnce() {
    session.clearToken()
    if (!tokenFresh()) return relogin()
    return exchange()
  }
  async function signup() {
    if (!tokenFresh()) return relogin()
    return exchange(true)
  }
  async function invitePreview(code) {
    const res = await post(LIFF_PREVIEW_ACTION, { code })
    if (res.offline) return previewFail('offline', `連不上 ${res.offline}`)
    const body = await jsonOf(res, '看邀請')
    if (!res.ok || typeof body?.valid !== 'boolean') return previewFail(reasonOf(res.ok ? 500 : res.status), `${res.status} ${typeof body?.error === 'string' ? body.error : ''}`.trim())
    const name = v => (typeof v === 'string' && v ? v : '')
    return { ok: true, valid: body.valid, inviter: name(body.inviter_name), room: name(body.room_name) }
  }
  return {
    boot: () => (ready ??= bootOnce()),
    renew() {
      renewing ??= renewOnce().finally(() => { renewing = null })
      return renewing
    },
    signup,
    again,
    invitePreview,
    failure: () => failure,
    stopped: () => failure === LIFF_AGAIN_REASON,
    signedIn: () => session.signedIn(),
  }
}
