import { t } from '../i18n/t.mjs'

export const PAIR_ROOM_RE = /^dm-[0-9a-f]{20}$/
export const RESEND_MS = 10 * 60_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const seqOf = v => (Number.isSafeInteger(v) && v > 0 ? v : null)
const isRoom = v => typeof v === 'string' && PAIR_ROOM_RE.test(v)
const isId = v => typeof v === 'string' && UUID.test(v)

export function createDmState() {
  const st = { on: false }
  return {
    get on() { return st.on },
    note(r) { if (r && typeof r === 'object') st.on = r.dm_rooms === true },
  }
}

export function createResend({ now = Date.now, newId = () => globalThis.crypto.randomUUID() } = {}) {
  const held = new Map()
  return {
    take(room, body) {
      const h = held.get(room)?.get(body)
      held.get(room)?.delete(body)
      return h && now() - h.at < RESEND_MS ? h.id : newId()
    },
    keep(room, body, id) {
      if (!held.has(room)) held.set(room, new Map())
      held.get(room).set(body, { id, at: now() })
    },
    drop: room => held.delete(room),
  }
}

export function withPairs(base, { dm, now, newId }) {
  const seats = new Map()
  const resend = createResend({ now, newId })
  const usable = () => dm.on && typeof base.pair === 'function'

  async function roomFor(payload) {
    const r = await base.pair('pair_open', { node: payload.to_node, ...(payload.to_agent ? { agent: payload.to_agent } : {}) })
    if (!isRoom(r?.room)) throw new Error(t('chat.pair_not_opened'))
    return r.room
  }

  async function post(room, payload, reply) {
    const client_id = resend.take(room, payload.body)
    try {
      const r = await base.pair('room_post', { room, body: payload.body, client_id, ...(reply ? { reply_to: reply } : {}), ...(typeof payload.expects_reply === 'boolean' ? { expects_reply: payload.expects_reply } : {}), ...(payload.voice === true ? { voice: true } : {}) })
      if (!seqOf(r?.seq) || !isId(r?.id)) throw new Error(t('chat.pair_no_seq'))
      return r
    } catch (e) { resend.keep(room, payload.body, client_id); throw e }
  }

  return {
    ...base,
    async inbox() {
      const r = await base.inbox()
      for (const m of Array.isArray(r?.messages) ? r.messages : []) {
        if (!isId(m?.id) || !isRoom(m.room) || !seqOf(m.seq)) continue
        seats.set(m.id, { room: m.room, seq: m.seq })
        resend.drop(m.room)
      }
      return r
    },
    async send(payload) {
      if (!usable() || typeof payload?.body !== 'string') return base.send(payload)
      const back = payload.reply_to ? seats.get(payload.reply_to) : null
      if (payload.reply_to && !back) return base.send(payload)
      const room = await roomFor(payload)
      if (back && back.room !== room) return base.send(payload)
      const r = await post(room, payload, back?.seq)
      seats.set(r.id, { room, seq: r.seq })
      return { id: r.id }
    },
  }
}
