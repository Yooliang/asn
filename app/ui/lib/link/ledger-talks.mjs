import { ledgerLog } from './ledger-gate.mjs'

const ME = 'u:me'
const hasText = m => typeof m?.body === 'string'
const inRoom = m => typeof m?.room === 'string' && Number.isSafeInteger(m.seq) && m.seq > 0
const rowsOf = r => (Array.isArray(r?.messages) ? r.messages : [])

const ledgerRow = (m, peer) => ({
  seq: m.seq, legacy_id: m.id, from: m.dir === 'me' ? ME : peer, from_node: m.from_node, body: m.body, at: m.created_at,
  ...(m.attachments ? { attachments: m.attachments } : {}),
})

export function withTalkLedger(base, gate) {
  const rooms = new Map()

  async function keep(at, peer, rows) {
    const room = rows.findLast(inRoom)?.room
    if (!room || !rows.every(hasText)) return
    rooms.set(peer, room)
    const messages = rows.filter(m => inRoom(m) && m.room === room).sort((a, b) => a.seq - b.seq).map(m => ledgerRow(m, peer))
    await gate.take(at, room, { since: messages[0].seq - 1, messages, last_seq: messages.at(-1).seq, full: false })
  }

  async function history(node, agent, partnerId, before, limit) {
    const ask = held => base.history(node, agent, partnerId, before, limit, held)
    if (!gate.on) return ask()
    const peer = partnerId ? `p:${partnerId}` : `n:${node}${agent ? `/${agent}` : ''}`
    const at = gate.turn, room = rooms.get(peer)
    const { text, from, to } = room ? await gate.heldTail(room) : { to: 0 }
    let r = await ask(to ? { room, from, to } : undefined)
    if (to && rowsOf(r).length) {
      r = { ...r, messages: r.messages.map(m => (hasText(m) || m.room !== room || !text.has(m.seq) ? m : { ...m, body: text.get(m.seq) })) }
      if (!r.messages.every(hasText)) {
        ledgerLog(`ledger is short in ${room}, reading ${r.messages.length} row(s) again from the backend`)
        r = await ask()
      }
    }
    await keep(at, peer, rowsOf(r))
    return r
  }

  return { ...base, history }
}
