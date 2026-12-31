import { readHeld, whole } from './ledger-gate.mjs'

const ME = 'u:me'
const inRoom = m => typeof m?.room === 'string' && Number.isSafeInteger(m.seq) && m.seq > 0

const ledgerRow = (m, peer) => ({
  seq: m.seq, legacy_id: m.id, dir: m.dir, from: m.dir === 'me' ? ME : peer, from_node: m.from_node, body: m.body, at: m.created_at,
  ...(m.attachments ? { attachments: m.attachments } : {}),
})

export function withTalkLedger(base, gate) {
  const rooms = new Map()

  async function keep(at, peer, before, r) {
    if (at !== gate.turn || !whole(r)) return
    const room = r.messages.findLast(inRoom)?.room
    if (!room) return
    if (!before || !rooms.has(peer)) {
      rooms.set(peer, room)
      void gate.pair(peer, room)
    }
    const messages = r.messages.filter(m => inRoom(m) && m.room === room).sort((a, b) => a.seq - b.seq).map(m => ledgerRow(m, peer))
    await gate.take(at, room, { since: messages[0].seq - 1, messages, last_seq: messages.at(-1).seq, full: false, key: r.key, seen: true })
  }

  async function history(node, agent, partnerId, before, limit) {
    const ask = held => base.history(node, agent, partnerId, before, limit, held ?? undefined)
    if (!gate.on) return ask()
    const peer = partnerId ? `p:${partnerId}` : `n:${node}${agent ? `/${agent}` : ''}`
    const at = gate.turn, room = rooms.get(peer) ?? await gate.roomOf(peer)
    const { text, from, to } = room ? await gate.heldTail(room) : { to: 0 }
    const r = await readHeld({ book: room, held: to ? { room, from, to } : null, ask, textOf: m => (m.room === room ? text.get(m.seq) : null) })
    await keep(at, peer, before, r)
    return r
  }

  return { ...base, history }
}
