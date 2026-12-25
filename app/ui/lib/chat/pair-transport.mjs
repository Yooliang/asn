import { isPartnerId } from '../partner-id.mjs'

export const PAIR_ROOM_RE = /^dm-[0-9a-f]{20}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const PAIR_PULL_LIMIT = 50
export const PAIR_ACK_MAX = 100

const seqOf = v => (Number.isSafeInteger(v) && v > 0 ? v : null)

export function createDmState() {
  const st = { on: false, pairs: [] }
  return {
    get on() { return st.on },
    get pairs() { return st.pairs },
    note(r) {
      if (!r || typeof r !== 'object') return
      st.on = r.dm_rooms === true
      st.pairs = st.on && Array.isArray(r.pairs) ? r.pairs.filter(p => PAIR_ROOM_RE.test(String(p?.room ?? ''))) : []
    },
  }
}

export const pairOfPartner = (pairs, partnerId) => (isPartnerId(partnerId) ? pairs.find(p => p?.peer?.partner_id === partnerId) ?? null : null)

export const needsPull = p => p?.pending === null || p?.pending === undefined || (Number.isFinite(p.pending) && p.pending > 0)

export function inboxMail(m, peer, { windowName, legacyOf }) {
  if (!m || m.for_me !== true || m.pending !== true || !UUID.test(String(m.legacy_id ?? ''))) return null
  const reply = legacyOf(m.reply_to_seq)
  return {
    id: m.legacy_id, from_node: m.from_node ?? peer?.node ?? null, from_agent: m.from_name ?? peer?.name ?? '',
    ...(isPartnerId(peer?.partner_id) ? { from_partner_id: peer.partner_id } : {}),
    from_owner: true, to_agent: windowName, body: typeof m.body === 'string' ? m.body : '', created_at: m.at,
    expects_reply: m.expects_reply === true, ...(reply ? { reply_to: reply } : {}),
    ...(Array.isArray(m.attachments) ? { attachments: m.attachments } : {}), ...(m.voice === true ? { voice: true } : {}),
  }
}

export function historyRow(m, me) {
  if (!m || m.from_kind === 'system' || !UUID.test(String(m.legacy_id ?? '')) || typeof m.body !== 'string') return null
  return { id: m.legacy_id, dir: m.from === me ? 'me' : 'them', body: m.body, created_at: m.at, from_node: m.from_node ?? null, ...(Array.isArray(m.attachments) ? { attachments: m.attachments } : {}) }
}

export function withPairs(base, { dm, windowName = () => '', log = () => {} }) {
  const act = (action, body) => base.pair(action, body)
  const where = new Map()
  const legacy = new Map()
  const atOf = new Map()
  const remember = (room, m) => {
    if (!UUID.test(String(m?.legacy_id ?? '')) || !seqOf(m.seq)) return
    legacy.set(`${room}#${m.seq}`, m.legacy_id)
    const t = Date.parse(m.at)
    if (Number.isFinite(t)) { const a = atOf.get(room) ?? []; a.push([t, m.seq]); atOf.set(room, a) }
  }
  const usable = () => dm.on && typeof base.pair === 'function'

  async function roomFor(payload) {
    const r = await act('pair_open', { node: payload.to_node, ...(payload.to_agent ? { agent: payload.to_agent } : {}) })
    if (!PAIR_ROOM_RE.test(String(r?.room ?? ''))) throw new Error('兩人對話開不起來')
    return r.room
  }

  async function pairInbox() {
    if (typeof base.rooms === 'function') dm.note(await base.rooms())
    if (!dm.on) return []
    const out = [], failed = []
    for (const p of dm.pairs.filter(needsPull)) {
      try {
        const since = Number.isSafeInteger(p.cursor?.acked_seq) ? p.cursor.acked_seq : 0
        const r = await act('room_read', { room: p.room, since, limit: PAIR_PULL_LIMIT, mark: false })
        for (const m of Array.isArray(r?.messages) ? r.messages : []) {
          remember(p.room, m)
          const mail = inboxMail(m, r.peer ?? p.peer, { windowName: windowName(), legacyOf: s => legacy.get(`${p.room}#${s}`) ?? null })
          if (mail) { where.set(mail.id, { room: p.room, seq: m.seq }); out.push(mail) }
        }
      } catch (e) { log(`pair read ${p.room} failed: ${e.message}`); failed.push(p.room) }
    }
    if (failed.length) throw new Error(`兩人對話讀不到（${failed.length} 間）`)
    return out
  }

  return {
    ...base,
    async inbox() {
      const old = await base.inbox()
      if (!usable()) return old
      const extra = await pairInbox()
      if (!extra.length) return old
      return { ...(old ?? {}), messages: [...(Array.isArray(old?.messages) ? old.messages : []), ...extra] }
    },
    async ack(ids) {
      const list = Array.isArray(ids) ? ids : []
      const mine = list.filter(i => where.has(i))
      const rest = list.filter(i => !where.has(i))
      const byRoom = new Map()
      for (const i of mine) { const w = where.get(i); byRoom.set(w.room, [...(byRoom.get(w.room) ?? []), w.seq]) }
      for (const [room, seqs] of byRoom) {
        for (let k = 0; k < seqs.length; k += PAIR_ACK_MAX) await act('room_ack', { room, seqs: seqs.slice(k, k + PAIR_ACK_MAX) })
        for (const i of mine) if (where.get(i)?.room === room) where.delete(i)
      }
      return rest.length || !mine.length ? base.ack(rest) : { ok: true }
    },
    async send(payload) {
      if (!usable() || typeof payload?.body !== 'string') return base.send(payload)
      const back = payload.reply_to ? [...legacy].find(([, id]) => id === payload.reply_to) : null
      if (payload.reply_to && !back) return base.send(payload)
      const room = await roomFor(payload)
      const reply = back?.[0].startsWith(`${room}#`) ? Number(back[0].slice(room.length + 1)) : null
      if (back && !reply) return base.send(payload)
      const r = await act('room_post', { room, body: payload.body, ...(reply ? { reply_to: reply } : {}), ...(typeof payload.expects_reply === 'boolean' ? { expects_reply: payload.expects_reply } : {}), ...(payload.voice === true ? { voice: true } : {}) })
      if (!seqOf(r?.seq) || !UUID.test(String(r?.id ?? ''))) throw new Error('兩人對話沒有回寄出的序號')
      legacy.set(`${room}#${r.seq}`, r.id)
      return { id: r.id }
    },
    async history(node, agent, partnerId, before, limit) {
      const old = await base.history(node, agent, partnerId, before, limit)
      if (!usable() || before) return old
      const p = pairOfPartner(dm.pairs, partnerId)
      if (!p) return old
      const r = await act('room_read', { room: p.room, tail: true, limit: limit || PAIR_PULL_LIMIT, mark: false })
      const rows = (Array.isArray(r?.messages) ? r.messages : []).map(m => { remember(p.room, m); return historyRow(m, r.key) }).filter(Boolean)
      return { ...(old ?? {}), messages: [...(Array.isArray(old?.messages) ? old.messages : []), ...rows] }
    },
    async readSync(body) {
      const res = await base.readSync(body)
      if (!usable()) return res
      const failed = []
      for (const mk of Array.isArray(body?.marks) ? body.marks : []) {
        const p = pairOfPartner(dm.pairs, mk?.key)
        const seq = p && Math.max(0, ...(atOf.get(p.room) ?? []).filter(([t]) => t <= mk.at).map(([, s]) => s))
        if (!p || !seq || seq <= (p.read_seq ?? 0)) continue
        try { await act('room_read', { room: p.room, since: seq - 1, limit: 1, mark: true }) } catch (e) { log(`pair read mark ${p.room} failed: ${e.message}`); failed.push(p.room) }
      }
      if (failed.length) throw new Error(`兩人對話的已讀沒送到（${failed.length} 間）`)
      return res
    },
  }
}
