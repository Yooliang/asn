import { CONNECT_FAILED, OFFLINE_TEXT } from '../notice/plain-errors.mjs'
import { createUplink } from './web-uplink.mjs'

export const WEB_USER_HEADER = 'x-asn-user'
export const WEB_DEVICE_HEADER = 'x-asn-web'
export const SIGNED_OUT_CODE = 'auth:signed_out'
export const SIGNED_OUT_TEXT = '尚未登入，請先登入'
export const FORBIDDEN_CODE = 'web:forbidden'
export const FORBIDDEN_TEXT = '網頁版不能做這件事'
export const TOO_MANY_TEXT = '操作太頻繁，請稍後再試'
export const REQUEST_TIMEOUT_MS = 30_000
export const RESEND_WAITS_MS = Object.freeze([200, 500, 1000])

export const signedOutError = () => Object.assign(new Error(SIGNED_OUT_TEXT), { code: SIGNED_OUT_CODE })

const lost = () => Object.assign(new Error(`${CONNECT_FAILED}：${OFFLINE_TEXT}`), { lost: true })
const sameLetter = (action, options) => action === 'send' && typeof options?.body?.client_id === 'string'
const mayHaveArrived = e => e?.lost === true || (e?.status >= 502 && e?.status <= 504)
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

const queryOf = query => Object.fromEntries(Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== ''))

const urlOf = (base, action, query) =>
  `${base.replace(/\/+$/, '')}?action=${encodeURIComponent(action)}${Object.entries(queryOf(query)).map(([k, v]) => `&${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('')}`

const failure = (action, status, code, log) => {
  log('[ASN]', `網頁後台 ${action} 回 ${status} ${code}`)
  if (status === 401) return signedOutError()
  if (status === 403 && code === 'web_forbidden') return Object.assign(new Error(FORBIDDEN_TEXT), { code: FORBIDDEN_CODE })
  if (status === 429) return Object.assign(new Error(TOO_MANY_TEXT), { status, backendCode: code })
  return Object.assign(new Error(`${action} HTTP ${status} ${code}`.trim()), { status, backendCode: code })
}

export function createBackend({ base, session, fetchFn = (...a) => globalThis.fetch(...a), log = console.warn, timeoutMs = REQUEST_TIMEOUT_MS, prepare = null, onSignedOut = null, uplink = () => null, resendWaitsMs = RESEND_WAITS_MS }) {
  const askLink = createUplink({ find: () => uplink(), log })
  const enter = async () => {
    if (prepare) await prepare()
    if (!session.signedIn()) throw signedOutError()
  }
  async function send(action, { query, body, keepalive = false } = {}) {
    await enter()
    const init = {
      method: body === undefined ? 'GET' : 'POST',
      headers: { [WEB_USER_HEADER]: `Bearer ${session.token()}`, [WEB_DEVICE_HEADER]: session.deviceId(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(keepalive ? { keepalive: true } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    }
    let res
    try { res = await fetchFn(urlOf(base, action, query), init) } catch (e) {
      log('[ASN]', `網頁後台 ${action} 連不上：${e?.name ?? 'Error'}`)
      throw lost()
    }
    if (!res.ok) {
      let code = ''
      try { const parsed = await res.json(); code = typeof parsed?.error === 'string' ? parsed.error : '' } catch (e) { log('[ASN]', `網頁後台 ${action} 的錯誤回應不是 JSON：${String(e?.message ?? e)}`) }
      if (res.status === 401 && onSignedOut) onSignedOut()
      throw failure(action, res.status, code, log)
    }
    return res
  }
  async function viaLink(action, { query, body, keepalive = false } = {}) {
    if (keepalive || !uplink()) return null
    await enter()
    const got = await askLink(action, { q: queryOf(query), b: body ?? null, s: session.token(), d: session.deviceId() })
    if (got.go === 'refused') throw failure(action, got.status, got.code, log)
    if (got.go === 'lost') throw lost()
    return got.go === 'done' ? got : null
  }
  async function once(action, options) {
    const linked = await viaLink(action, options)
    if (linked) return linked.body
    const res = await send(action, options)
    let text
    try { text = await res.text() } catch (e) {
      log('[ASN]', `網頁後台 ${action} 的回應讀到一半斷了：${e?.name ?? 'Error'}`)
      throw lost()
    }
    if (!text) return null
    try { return JSON.parse(text) } catch (e) {
      log('[ASN]', `網頁後台 ${action} 的回應不是 JSON：${String(e?.message ?? e)}`)
      throw new Error(`${action} 的回應格式不對`)
    }
  }
  return {
    async call(action, options) {
      const waits = sameLetter(action, options) ? resendWaitsMs : []
      const until = Date.now() + timeoutMs
      for (let i = 0; ; i++) {
        try { return await once(action, options) } catch (e) {
          if (i >= waits.length || !mayHaveArrived(e) || Date.now() >= until) throw e
          log('[ASN]', `網頁後台 ${action} 沒有等到結果，用同一個編號再寄一次（第 ${i + 1} 次）`)
          await pause(waits[i])
        }
      }
    },
    async bytes(action, options) {
      const res = await send(action, options)
      return { mime: res.headers.get('content-type') ?? '', data: new Uint8Array(await res.arrayBuffer()) }
    },
    async ping(action, options) { if (!await viaLink(action, options)) await send(action, options) },
  }
}
