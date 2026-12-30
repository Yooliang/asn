import { msgOf } from '../notice/plain-errors.mjs'
import { readHeld, whole } from './ledger-gate.mjs'

const goneFrom = e => /not_member|HTTP 40[34]\b/.test(msgOf(e))

export function withLedger(base, gate) {
  async function read(args) {
    const { room, since, limit } = args
    if (!gate.on || args.agent || !Number.isSafeInteger(since) || !(limit > 0)) return base.read(args)
    const at = gate.turn
    const { text, to } = await gate.heldHead(room, { from: since + 1, to: since + limit })
    let r
    try {
      r = await readHeld({ book: room, held: to, ask: held => base.read(held ? { ...args, held_to: held } : args), textOf: m => text.get(m.seq) })
    } catch (e) {
      if (goneFrom(e)) gate.drop(room)
      throw e
    }
    if (whole(r) && Number.isSafeInteger(r.last_seq)) {
      const messages = r.messages.filter(m => m.seq > since)
      await gate.take(at, room, { since, messages, last_seq: r.last_seq, full: messages.length >= limit, key: r.key, seen: args.mark === true })
    }
    return r
  }

  return {
    ...base,
    async rooms() {
      const r = await base.rooms()
      gate.note(r)
      return r
    },
    read,
    landed(room, messages) { if (gate.on && whole({ messages })) void gate.land(room, messages) },
  }
}
