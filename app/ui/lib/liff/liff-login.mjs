import { WEB_DEVICE_HEADER } from '../web/web-backend.mjs'

export const LIFF_LOGIN_ACTION = 'liff_login'
export const LIFF_TEXT = Object.freeze({
  unusable: '無法使用，請聯絡邀請你的人',
  noToken: '讀不到 LINE 的登入資料，請關掉再從 LINE 打開一次',
  busy: 'ASN 現在太忙，請稍後再從 LINE 打開一次',
  offline: '連不上 ASN，請檢查網路後再從 LINE 打開一次',
  redirecting: 'LINE 要重新登入一次，畫面會自己重新打開',
})

const reasonOf = status => (status === 429 || status === 503 ? 'busy' : status === 0 ? 'offline' : 'unusable')

export function createLiffLogin({ sdk, liffId, base, session, fetchFn = (...a) => globalThis.fetch(...a), now = () => Date.now(), reload = () => globalThis.location.reload(), log = console.warn }) {
  let ready = null
  let renewing = null
  let failure = ''
  const fail = (why, detail) => {
    failure = why
    log('[ASN]', `LINE 登入沒完成：${detail}`)
    return { ok: false, reason: why }
  }
  const tokenFresh = () => {
    const exp = Number(sdk.getDecodedIDToken?.()?.exp)
    return !Number.isFinite(exp) || exp * 1000 > now()
  }
  const relogin = () => {
    if (sdk.isInClient?.()) reload()
    else sdk.login()
    return { ok: false, reason: 'redirecting' }
  }
  async function exchange() {
    const idToken = sdk.getIDToken()
    if (typeof idToken !== 'string' || !idToken) return fail('noToken', '沒有 ID token')
    let res
    try {
      res = await fetchFn(`${base.replace(/\/+$/, '')}?action=${LIFF_LOGIN_ACTION}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [WEB_DEVICE_HEADER]: session.deviceId() },
        body: JSON.stringify({ id_token: idToken }),
      })
    } catch (e) {
      return fail('offline', `連不上 ${e?.name ?? 'Error'}`)
    }
    let body = null
    try { body = await res.json() } catch (e) { log('[ASN]', `LINE 登入的回應不是 JSON：${String(e?.message ?? e)}`) }
    if (!res.ok) return fail(reasonOf(res.status), `${res.status} ${typeof body?.error === 'string' ? body.error : ''}`.trim())
    if (typeof body?.access_token !== 'string' || !body.access_token) return fail('unusable', '回應沒有憑證')
    session.setToken(body.access_token)
    failure = ''
    return { ok: true }
  }
  async function bootOnce() {
    try { await sdk.init({ liffId }) } catch (e) { return fail('unusable', `初始化失敗 ${String(e?.message ?? e)}`) }
    if (!sdk.isLoggedIn()) {
      sdk.login()
      return { ok: false, reason: 'redirecting' }
    }
    if (!tokenFresh()) return sdk.isInClient?.() ? fail('noToken', 'LINE 給的 ID token 已過期') : relogin()
    return exchange()
  }
  async function renewOnce() {
    session.clearToken()
    if (!tokenFresh()) return relogin()
    return exchange()
  }
  return {
    boot: () => (ready ??= bootOnce()),
    renew() {
      renewing ??= renewOnce().finally(() => { renewing = null })
      return renewing
    },
    failure: () => failure,
    signedIn: () => session.signedIn(),
  }
}
