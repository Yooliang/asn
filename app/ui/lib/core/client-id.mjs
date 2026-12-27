export const newClientId = () => globalThis.crypto.randomUUID()

export const SAME_PRESS_MS = 10 * 60 * 1000

export function createSamePress({ newId = newClientId, now = Date.now } = {}) {
  const waiting = new Map()
  const idFor = (who, key) => {
    for (const [k, w] of waiting) if (now() - w.at >= SAME_PRESS_MS) waiting.delete(k)
    const id = waiting.get(key)?.id ?? newId()
    waiting.set(key, { who, id, at: now() })
    return id
  }
  return async (who, body, send) => {
    const r = await send({ ...body, client_id: idFor(who, JSON.stringify(body)) })
    if (r?.id) for (const [key, w] of waiting) if (w.who === who) waiting.delete(key)
    return r
  }
}

const samePress = createSamePress()
const isRecord = v => typeof v === 'object' && v !== null && !Array.isArray(v)

export const sendLaunch = (body, send) => (isRecord(body) ? samePress(`launch ${body.node} ${body.name}`, body, send) : send(body))
export const sendPartnerOp = (body, send) => (isRecord(body) && body.op !== 'info' ? samePress(`op ${body.node} ${body.partner_id || body.name}`, body, send) : send(body))
