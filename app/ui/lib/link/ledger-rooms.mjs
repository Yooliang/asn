import { msgOf } from '../notice/plain-errors.mjs'
import { ledgerLog } from './ledger-gate.mjs'

const hasText = m => typeof m?.body === 'string'
const goneFrom = e => /not_member|HTTP 40[34]\b/.test(msgOf(e))
const join = (r, text) => ({ ...r, messages: r.messages.map(m => (hasText(m) || !text.has(m.seq) ? m : { ...m, body: text.get(m.seq) })) })
const whole = r => Array.isArray(r?.messages) && r.messages.every(hasText)

export function withLedger(base, gate) {
  async function read(args) {
    const { room, since, limit } = args
    if (!gate.on || args.agent || !Number.isSafeInteger(since) || !(limit > 0)) return base.read(args)
    const at = gate.turn
    const { text, to } = await gate.held(room, { from: since + 1, to: since + limit })
    let r
    try {
      r = await base.read(to ? { ...args, held_to: to } : args)
      if (to && Array.isArray(r?.messages)) {
        r = join(r, text)
        if (!whole(r)) {
          ledgerLog(`ledger is short in ${room}, reading ${r.messages.length} row(s) again from the backend`)
          r = await base.read(args)
        }
      }
    } catch (e) {
      if (goneFrom(e)) gate.drop(room)
      throw e
    }
    if (whole(r) && Number.isSafeInteger(r.last_seq)) {
      const messages = r.messages.filter(m => m.seq > since)
      await gate.take(at, room, { since, messages, last_seq: r.last_seq, full: messages.length >= limit })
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
