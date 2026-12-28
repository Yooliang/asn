import { newClientId } from '../core/client-id.mjs'
import { t } from '../i18n/t.mjs'
import { isSignedOut, msgOf } from '../notice/plain-errors.mjs'

export const PAIR_ROOM_RE = /^dm-[0-9a-f]{20}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const seqOf = v => (Number.isSafeInteger(v) && v > 0 ? v : null)
const isRoom = v => typeof v === 'string' && PAIR_ROOM_RE.test(v)
const isId = v => typeof v === 'string' && UUID.test(v)
const asDevice = key => typeof key === 'string' && !key.startsWith('u:')

export function createDmState() {
  const st = { on: false }
  return {
    get on() { return st.on },
    off() { st.on = false },
    note(r) { if (r && typeof r === 'object') st.on = r.dm_rooms === true },
  }
}

const OLD_WAY = Symbol('old way')
const windowRefused = e => isSignedOut(e) || /HTTP 4(?!29)\d\d\b/.test(msgOf(e))
const roomRefused = e => isSignedOut(e) || /HTTP 40[34]\b/.test(msgOf(e))
const switchedOff = e => /HTTP 40[34]\b.*not_(?:found|member)/.test(msgOf(e))

export function withPairs(base, { dm, newId = newClientId }) {
  const seats = new Map()
  const usable = () => dm.on && typeof base.pair === 'function'

  async function ask(action, body, refused) {
    try { return await base.pair(action, body) } catch (e) {
      if (!refused(e)) throw e
      console.info('[ASN]', `${action} refused, sending the old way: ${msgOf(e)}`)
      if (switchedOff(e)) dm.off()
      return OLD_WAY
    }
  }

  async function open(payload) {
    const r = await ask('pair_open', { node: payload.to_node, ...(payload.to_agent ? { agent: payload.to_agent } : {}) }, windowRefused)
    if (r === OLD_WAY || asDevice(r?.key)) return OLD_WAY
    if (!isRoom(r?.room)) throw new Error(t('chat.pair_not_opened'))
    return r.room
  }

  async function post(room, payload, reply) {
    const r = await ask('room_post', { room, body: payload.body, client_id: isId(payload.client_id) ? payload.client_id : newId(), ...(reply ? { reply_to: reply } : {}), ...(typeof payload.expects_reply === 'boolean' ? { expects_reply: payload.expects_reply } : {}), ...(payload.voice === true ? { voice: true } : {}) }, roomRefused)
    if (r !== OLD_WAY && (!isId(r?.id) || !(seqOf(r.seq) || r.duplicate === true))) throw new Error(t('chat.pair_no_seq'))
    return r
  }

  return {
    ...base,
    async inbox() {
      const r = await base.inbox()
      for (const m of Array.isArray(r?.messages) ? r.messages : []) if (isId(m?.id) && isRoom(m.room) && seqOf(m.seq)) seats.set(m.id, { room: m.room, seq: m.seq })
      return r
    },
    async send(payload) {
      if (!usable() || typeof payload?.body !== 'string') return base.send(payload)
      const back = payload.reply_to ? seats.get(payload.reply_to) : null
      if (payload.reply_to && !back) return base.send(payload)
      const room = await open(payload)
      if (room === OLD_WAY || (back && back.room !== room)) return base.send(payload)
      const r = await post(room, payload, back?.seq)
      if (r === OLD_WAY) return base.send(payload)
      if (seqOf(r.seq)) seats.set(r.id, { room, seq: r.seq })
      return { id: r.id }
    },
  }
}
