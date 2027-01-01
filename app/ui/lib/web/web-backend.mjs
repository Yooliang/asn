import { timeoutSignal } from './timeout-signal.mjs'
import { CONNECT_FAILED, OFFLINE_TEXT } from '../notice/plain-errors.mjs'
import { TENANT_INACTIVE_CODE, suspendedError } from '../notice/suspended.mjs'
import { PIN_CODE, PIN_TEXT } from './web-pin.mjs'
import { createUplink } from './web-uplink.mjs'
import { MUST_HAVE } from './action-retry.mjs'
import { PAIR_ROOM_RE } from '../chat/pair-transport.mjs'

export const WEB_USER_HEADER = 'x-asn-user'
export const WEB_DEVICE_HEADER = 'x-asn-web'
export const SIGNED_OUT_CODE = 'auth:signed_out'
export const SIGNED_OUT_TEXT = '尚未登入，請先登入'
export const FORBIDDEN_CODE = 'web:forbidden'
export const FORBIDDEN_TEXT = '網頁版不能做這件事'
export const TOO_MANY_TEXT = '操作太頻繁，請稍後再試'
export const WEB_FULL_CODE = 'web_full'
export const REQUEST_TIMEOUT_MS = 30_000
export const RESEND_WAITS_MS = Object.freeze([200, 500, 1000])

export const signedOutError = () => Object.assign(new Error(SIGNED_OUT_TEXT), { code: SIGNED_OUT_CODE })

const offline = () => new Error(`${CONNECT_FAILED}：${OFFLINE_TEXT}`)
const lost = () => Object.assign(offline(), { lost: true })
const isLetter = (action, options) => action === 'send' || (action === 'room_post' && PAIR_ROOM_RE.test(options?.body?.room))
const sameLetter = (action, options) => isLetter(action, options) && typeof options?.body?.client_id === 'string'
const mayHaveArrived = e => e?.lost === true || (e?.status >= 502 && e?.status <= 504)
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const SHAPE = Object.freeze({ string: v => typeof v === 'string', count: v => Number.isInteger(v) && v >= 0, list: v => Array.isArray(v) })
const fromBackend = (action, data) => {
  if (!Object.hasOwn(MUST_HAVE, action)) return true
  const [key, shape] = MUST_HAVE[action]
  return data !== null && typeof data === 'object' && !Array.isArray(data) && SHAPE[shape](data[key])
}

const queryOf = query => Object.fromEntries(Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== ''))

const urlOf = (base, action, query) =>
  `${base.replace(/\/+$/, '')}?action=${encodeURIComponent(action)}${Object.entries(queryOf(query)).map(([k, v]) => `&${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('')}`

const suspended = (status, code) => status === 403 && code === TENANT_INACTIVE_CODE

const failure = (action, status, data, log) => {
  const code = typeof data?.error === 'string' ? data.error : ''
  log('[ASN]', `網頁後台 ${action} 回 ${status} ${code}`)
  if (status === 401) return code ? signedOutError() : offline()
  if (suspended(status, code)) return suspendedError()
  if (status === 403 && code === 'web_forbidden') return Object.assign(new Error(FORBIDDEN_TEXT), { code: FORBIDDEN_CODE })
  if (status === 403 && code === 'web_pin') return Object.assign(new Error(PIN_TEXT.needed), { code: PIN_CODE })
  if (status === 429) return Object.assign(new Error(TOO_MANY_TEXT), { status, backendCode: code, data })
  const scope = code && typeof data.scope === 'string' && data.scope ? `:${data.scope}` : ''
  return Object.assign(new Error(`${action} HTTP ${status} ${code}${scope}`.trim()), { status, backendCode: code, data })
}

export function createBackend({ base, session, fetchFn = (...a) => globalThis.fetch(...a), log = console.warn, timeoutMs = REQUEST_TIMEOUT_MS, prepare = null, onSignedOut = null, onPin = null, uplink = () => null, resendWaitsMs = RESEND_WAITS_MS }) {
  const askLink = createUplink({ find: () => uplink(), log })
  const enter = async action => {
    if (prepare) await prepare(action)
    if (!session.signedIn()) throw signedOutError()
  }
  async function send(action, { query, body, keepalive = false, token = '', timeoutMs: waitMs = timeoutMs } = {}) {
    if (!token) await enter(action)
    const used = token || session.token()
    const init = {
      method: body === undefined ? 'GET' : 'POST',
      headers: { [WEB_USER_HEADER]: `Bearer ${used}`, [WEB_DEVICE_HEADER]: session.deviceId(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(keepalive ? { keepalive: true } : {}),
      signal: timeoutSignal(waitMs),
    }
    let res
    try { res = await fetchFn(urlOf(base, action, query), init) } catch (e) {
      log('[ASN]', `網頁後台 ${action} 連不上：${e?.name ?? 'Error'}`)
      throw lost()
    }
    if (!res.ok) {
      let data = null
      try { data = await res.json() } catch (e) { log('[ASN]', `網頁後台 ${action} 的錯誤回應不是 JSON：${String(e?.message ?? e)}`) }
      const code = typeof data?.error === 'string' ? data.error : ''
      if ((res.status === 401 || code === WEB_FULL_CODE || suspended(res.status, code)) && code && onSignedOut) onSignedOut(code, used)
      const err = failure(action, res.status, data, log)
      if (err.code === PIN_CODE && onPin) onPin(data)
      throw err
    }
    return res
  }
  async function viaLink(action, { query, body, keepalive = false, token = '' } = {}) {
    if (keepalive || token || !uplink()) return null
    await enter(action)
    const used = session.token()
    const got = await askLink(action, { q: queryOf(query), b: body ?? null, s: used, d: session.deviceId() })
    if (got.go === 'refused') {
      if (suspended(got.status, got.code) && onSignedOut) onSignedOut(got.code, used)
      throw failure(action, got.status, got.body, log)
    }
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
    try {
      const data = text ? JSON.parse(text) : null
      if (fromBackend(action, data)) return data
      throw new Error(`no ${MUST_HAVE[action][0]}`)
    } catch (e) {
      log('[ASN]', `網頁後台 ${action} 的回應不是 ASN 的回應：${e instanceof SyntaxError ? 'not JSON' : e.message}`)
      throw Object.assign(new Error(`${CONNECT_FAILED}：收到的不是 ASN 的回應${isLetter(action, options) ? '。這封信不確定有沒有寄出，先問對方有沒有收到再重寄' : ''}`), { lost: isLetter(action, options) })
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
