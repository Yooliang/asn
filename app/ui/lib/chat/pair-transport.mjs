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
const LOOK_BACK = 100
const windowRefused = e => isSignedOut(e) || /HTTP 4(?!29)\d\d\b/.test(msgOf(e))
const roomRefused = e => isSignedOut(e) || /HTTP 40[34]\b/.test(msgOf(e))
const fileRefused = e => isSignedOut(e) || /^room_post HTTP (?:40[34]\b|400 bad_attachment\b)/.test(msgOf(e))
const switchedOff = e => /HTTP 40[34]\b.*not_(?:found|member)/.test(msgOf(e))

export function withPairs(base, { dm, newId = newClientId }) {
  const seats = new Map()
  const usable = () => dm.on && typeof base.pair === 'function'

  const ask = (action, body, refused) => tryRoom(action, () => base.pair(action, body), refused)
  async function tryRoom(action, go, refused) {
    try { return await go() } catch (e) {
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

  const checked = r => {
    if (r !== OLD_WAY && (!isId(r?.id) || !(seqOf(r.seq) || r.duplicate === true))) throw new Error(t('chat.pair_no_seq'))
    return r
  }

  async function post(room, payload, reply) {
    const said = payload.nudge === true ? { nudge: true } : { body: payload.body }
    return checked(await ask('room_post', { room, ...said, client_id: isId(payload.client_id) ? payload.client_id : newId(), ...(reply ? { reply_to: reply } : {}), ...(typeof payload.expects_reply === 'boolean' ? { expects_reply: payload.expects_reply } : {}), ...(payload.voice === true ? { voice: true } : {}) }, roomRefused))
  }

  const seat = (id, room, seq) => { if (isId(id) && isRoom(room) && seqOf(seq)) seats.set(id, { room, seq }) }

  async function lookBack(room, id) {
    try {
      const r = await base.pair('room_read', { room, limit: LOOK_BACK, tail: true, mark: false })
      for (const m of Array.isArray(r?.messages) ? r.messages : []) seat(m?.legacy_id, room, m?.seq)
    } catch (e) { console.info('[ASN]', `room_read failed, cannot find the letter being answered: ${msgOf(e)}`) }
    return seats.get(id)
  }

  async function seatOf(payload) {
    const known = payload.reply_to ? seats.get(payload.reply_to) : null
    const room = await open(payload)
    if (room === OLD_WAY || !payload.reply_to) return { room }
    const back = known ?? await lookBack(room, payload.reply_to)
    if (back?.room === room) return { room, seq: back.seq }
    console.info('[ASN]', 'the letter being answered is not in this room, sending the old way')
    return { room: OLD_WAY }
  }

  async function sendAttachment(payload) {
    if (!usable()) return base.sendAttachment(payload)
    const { room, seq } = await seatOf(payload)
    if (room === OLD_WAY) return base.sendAttachment(payload)
    const { to_node: _node, to_agent: _agent, reply_to: _letter, person: _person, ...file } = payload
    const r = checked(await tryRoom('room_post', () => base.sendAttachment({ ...file, room, ...(seq ? { reply_to: seq } : {}) }), fileRefused))
    if (r === OLD_WAY) return base.sendAttachment(payload)
    seat(r.id, room, r.seq)
    return r
  }

  return {
    ...base,
    async inbox() {
      const r = await base.inbox()
      for (const m of Array.isArray(r?.messages) ? r.messages : []) seat(m?.id, m?.room, m?.seq)
      return r
    },
    async send(payload) {
      if (!usable() || !(payload?.nudge === true || typeof payload?.body === 'string')) return base.send(payload)
      const { room, seq } = await seatOf(payload)
      const r = room === OLD_WAY ? OLD_WAY : await post(room, payload, seq)
      if (r === OLD_WAY) return base.send(payload)
      seat(r.id, room, r.seq)
      return { id: r.id }
    },
    ...(typeof base.sendAttachment === 'function' ? { sendAttachment } : {}),
  }
}
