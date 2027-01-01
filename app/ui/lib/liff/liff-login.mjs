import { t } from '../i18n/t.mjs'
import { createLiffShare } from './liff-share.mjs'
import { OFFLINE_TEXT } from '../notice/plain-errors.mjs'
import { TENANT_INACTIVE_CODE } from '../notice/suspended.mjs'
import { REQUEST_TIMEOUT_MS, WEB_DEVICE_HEADER, WEB_FULL_CODE } from '../web/web-backend.mjs'
import { timeoutSignal } from '../web/timeout-signal.mjs'
import { visibleName } from '../partner/partner-name.mjs'
import { sessionStore } from '../settings/local-prefs.mjs'
import { liffStatePath } from './liff-route.mjs'
import { browserPage } from '../../shells/web-page.mjs'

export const LIFF_LOGIN_ACTION = 'liff_login'
export const LIFF_PREVIEW_ACTION = 'liff_invite_preview'
export const LIFF_SIGNUP_CONSENT_VERSION = '4409-v1'
const SIGNUP_CONSENT_REQUIRED = 'signup_consent_required'
export const LIFF_CONSENT_REASON = 'consent'
const LINE_TOO_OFTEN = 'line_too_often'
export const LIFF_AGAIN_REASON = 'again'
export const LIFF_TRIP_KEY = 'asnLiffLoginAt'
export const LIFF_TRIP_MS = 120_000
export const LIFF_TEXT = Object.freeze({
  unusable: '無法使用，請聯絡邀請你的人',
  noToken: '讀不到 LINE 的登入資料，請關掉再從 LINE 打開一次',
  busy: 'ASN 現在太忙，請稍後再試一次',
  get often() { return t('chat.line_too_often') },
  get suspended() { return t('login.suspended') },
  get full() { return t('login.too_many_places') },
  get room_closed() { return t('err.room_closed') },
  get member_limit() { return t('chat.room_full') },
  offline: OFFLINE_TEXT,
  redirecting: 'LINE 要重新登入一次，畫面會自己重新打開',
  consent: '要先同意 ASN 的隱私權政策才能建立帳號，請關掉再從 LINE 打開一次',
  again: '已經去過 LINE 登入，回來還是沒登入成功。請按「重新登入」再試一次，還是不行就檢查這台的日期和時間',
})

export const LIFF_RETRY_REASONS = Object.freeze(['busy', 'often', 'full', 'member_limit', 'offline'])
export const canRetry = reason => LIFF_RETRY_REASONS.includes(reason)

const reasonOf = status => (status === 408 || status === 429 || status >= 500 ? 'busy' : status === 0 ? 'offline' : 'unusable')
const REFUSED = Object.freeze({ [LINE_TOO_OFTEN]: 'often', [WEB_FULL_CODE]: 'full', [TENANT_INACTIVE_CODE]: 'suspended' })
const refusedWhy = (status, code) => (Object.hasOwn(REFUSED, String(code)) ? REFUSED[code] : reasonOf(status))
const SDK_UNKNOWN = 'UNKNOWN'
const SDK_TOKEN_REFUSED = 'INVALID_ID_TOKEN'
const pageLand = () => { const page = browserPage(); page.clean(liffStatePath(page.search()) ?? undefined) }
const initReason = e => (e?.name === 'TypeError' ? 'offline' : e?.code === SDK_UNKNOWN ? 'busy' : reasonOf(Number(e?.code)))

export function createLiffLogin({ sdk, liffId, base, session, fetchFn = (...a) => globalThis.fetch(...a), now = () => Date.now(), reload = () => globalThis.location.reload(), here = () => globalThis.location.origin + globalThis.location.pathname, land = pageLand, trips = sessionStore(), log = console.warn, share = createLiffShare({ log }), timeoutMs = REQUEST_TIMEOUT_MS }) {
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
    arrived()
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
  const tripFail = (what, e) => log('[ASN]', `去過 LINE 登入的時間${what}：${String(e?.message ?? e)}`)
  const readTrip = () => {
    try { return Number(trips?.getItem(LIFF_TRIP_KEY) ?? NaN) } catch (e) { tripFail('讀不到', e); return NaN }
  }
  const noteTrip = at => {
    try { trips?.setItem(LIFF_TRIP_KEY, String(at)) } catch (e) { tripFail('存不進去', e) }
  }
  let lastTrip = readTrip()
  const awaiting = () => lastTrip > 0
  const cameBack = () => now() >= lastTrip && now() - lastTrip < LIFF_TRIP_MS
  const again = () => {
    noteTrip(now())
    if (sdk.isLoggedIn()) sdk.logout()
    sdk.login({ redirectUri: here() })
    return { ok: false, reason: 'redirecting' }
  }
  const arrived = () => {
    if (!awaiting()) return
    lastTrip = NaN
    noteTrip('')
  }
  const holdTrip = () => { if (awaiting()) noteTrip(now()) }
  const goLine = () => (cameBack() ? fail(LIFF_AGAIN_REASON, '剛去過 LINE，回來還是沒有登入') : again())
  const signedOut = () => !sdk.isInClient?.() && !sdk.isLoggedIn()
  const tokenFresh = () => {
    if (signedOut()) return false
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
        signal: timeoutSignal(timeoutMs),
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
    if (!res.ok) return fail(refusedWhy(res.status, body?.error), `${res.status} ${typeof body?.error === 'string' ? body.error : ''}`.trim())
    if (body === null) return fail('offline', '回應沒有讀完')
    if (typeof body?.access_token !== 'string' || !body.access_token) return fail('unusable', '回應沒有憑證')
    keep(body.access_token, { who: share.whoOf(idToken, session.deviceId()), at: now() })
    return { ok: true }
  }
  async function bootOnce() {
    try { await sdk.init({ liffId }) } catch (e) {
      const detail = `初始化失敗 ${String(e?.message ?? e)}`
      if (e?.code === SDK_TOKEN_REFUSED && sdk.isLoggedIn() && sdk.getIDToken()) {
        log('[ASN]', detail)
        land()
        return together(() => exchange({ onRefused: sdk.isInClient?.() ? refused : relogin }))
      }
      const why = initReason(e)
      return fail(why === 'unusable' && awaiting() ? LIFF_AGAIN_REASON : why, detail)
    }
    if (!sdk.isLoggedIn()) return goLine()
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
  const signup = () => together(() => (signedOut() ? relogin() : exchange({ consent: true, onRefused: relogin })))
  async function invitePreview(code) {
    const res = await post(LIFF_PREVIEW_ACTION, { code })
    if (res.offline) return previewFail('offline', `連不上 ${res.offline}`)
    const body = await jsonOf(res, '看邀請')
    if (!res.ok || typeof body?.valid !== 'boolean') return previewFail(!res.ok ? reasonOf(res.status) : body === null ? 'offline' : 'unusable', `${res.status} ${typeof body?.error === 'string' ? body.error : ''}`.trim())
    return { ok: true, valid: body.valid, ...(body.reason && { reason: body.reason }), inviter: visibleName(body.inviter_name), room: visibleName(body.room_name) }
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
    again,
    holdTrip,
    invitePreview,
    failure: () => failure,
    stopped: () => failure === LIFF_AGAIN_REASON,
    signedIn: () => session.signedIn(),
  }
}
