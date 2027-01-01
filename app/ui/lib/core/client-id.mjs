import { sinceMs } from './paced-query.mjs'

export const newClientId = () => globalThis.crypto.randomUUID()

export const SAME_PRESS_MS = 10 * 60 * 1000

export function createSamePress({ newId = newClientId, now = Date.now } = {}) {
  const waiting = new Map()
  const idFor = (who, key) => {
    for (const [k, w] of waiting) if (sinceMs(w.at, now()) >= SAME_PRESS_MS) waiting.delete(k)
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

export const sendAcctSwitch = (body, send) => samePress(`switch ${body.node}`, body, send)
export const sendLaunch = (body, send) => samePress(`launch ${body.node} ${body.name}`, body, send)
export const sendPartnerOp = (body, send) => (body.op === 'info' ? send(body) : samePress(`op ${body.node} ${body.partner_id ?? body.name}`, body, send))
