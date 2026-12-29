import { LINK_VERSION } from '../link/link-core.mjs'
import { RETRY_KEY_OF, RETRY_SAFE_ACTIONS, RETRY_UNLESS } from './action-retry.mjs'

export const UPLINK_MAX_BYTES = 240 * 1024
export const LINK_TOKEN_ACTION = 'link_token'

const UNDONE = new Set(['https_only', 'busy', 'rate_limited', 'too_large', 'web_pin'])
const UNSURE = new Set(['timeout', 'unreachable', 'response_too_large'])

export function canResend(action, params) {
  if (RETRY_SAFE_ACTIONS.includes(action)) return !(RETRY_UNLESS[action] ?? []).some(k => (params?.[k] ?? null) !== null)
  if (!Object.hasOwn(RETRY_KEY_OF, action)) return false
  const key = params?.[RETRY_KEY_OF[action]]
  if (action === 'room_read') return typeof key === 'string' ? /^\d{1,15}$/.test(key) : Number.isInteger(key) && key >= 0
  return typeof key === 'number' || (typeof key === 'string' && key.length > 0)
}

export const outgoing = frame => {
  if (frame.t !== 'req') return frame
  const { b, ...rest } = frame
  return { ...rest, ...b }
}

export const incoming = frame => (frame?.v === LINK_VERSION && frame.t === 'res' ? { v: frame.v, t: frame.t, id: frame.id, ok: true, b: { status: frame.status, body: frame.b ?? null } } : frame)

export function createUplink({ find, log }) {
  const httpsOnly = new Set([LINK_TOKEN_ACTION])
  return async function ask(action, { q, b, s, d }) {
    const line = httpsOnly.has(action) ? null : find()
    if (!line) return { go: 'https' }
    const parts = { q, b, s, d }
    if (new TextEncoder().encode(JSON.stringify(parts)).length > UPLINK_MAX_BYTES) return { go: 'https' }
    const resend = canResend(action, { ...q, ...b })
    let got
    try { got = await line.request(action, parts, resend) } catch (e) {
      log('[ASN]', `網頁後台 ${action} 走常駐連線沒有回應：${e?.code ?? e?.name ?? 'Error'}`)
      return { go: resend || e?.code === 'fallback' ? 'https' : 'lost' }
    }
    const { status, body } = got
    if (status >= 200 && status < 300) return { go: 'done', body }
    const code = typeof body?.error === 'string' ? body.error : ''
    if (code === 'https_only') httpsOnly.add(action)
    if (status === 401 || UNDONE.has(code)) return { go: 'https' }
    if (status >= 502 && UNSURE.has(code)) {
      log('[ASN]', `網頁後台 ${action} 走常駐連線沒有結果：${code}`)
      return { go: resend ? 'https' : 'lost' }
    }
    return { go: 'refused', status, code, body }
  }
}
