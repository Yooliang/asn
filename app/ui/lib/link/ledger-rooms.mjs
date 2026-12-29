import { msgOf } from '../notice/plain-errors.mjs'

const seqOk = v => Number.isSafeInteger(v) && v > 0
const hasText = m => typeof m?.body === 'string'
const goneFrom = e => /not_member|HTTP 40[34]\b/.test(msgOf(e))

const log = line => console.info('[ASN]', line)

export function withLedger(base, { dm, ledger }) {
  let turn = 0

  async function guarded(what, run) {
    try { return await run() } catch (e) { log(`ledger ${what} failed, reading from the backend: ${msgOf(e)}`); return null }
  }

  async function heldIn({ room, since, limit }) {
    const r = await guarded('read', () => ledger.read(room, { from: since + 1, to: since + limit }))
    const upto = r?.missing?.length ? r.missing[0][0] - 1 : Infinity
    const text = new Map((r?.messages ?? []).filter(m => seqOk(m?.seq) && m.seq <= upto && typeof m.msg?.body === 'string').map(m => [m.seq, m.msg.body]))
    return { text, to: Math.max(0, ...text.keys()) }
  }

  const join = (r, text) => ({ ...r, messages: r.messages.map(m => (hasText(m) || !text.has(m.seq) ? m : { ...m, body: text.get(m.seq) })) })
  const whole = r => Array.isArray(r?.messages) && r.messages.every(hasText)

  async function keep({ room, since, limit, mark }, r, at) {
    if (at !== turn || !whole(r) || !Number.isSafeInteger(r.last_seq)) return
    const messages = r.messages.filter(m => m.seq > since)
    const took = await guarded('write', () => ledger.take(room, { since, messages, last_seq: r.last_seq, full: messages.length >= limit, key: r.key, seen: mark === true }))
    if (took === false) log(`ledger did not take ${messages.length} row(s) of ${room} after ${since}`)
  }

  async function read(args) {
    if (dm.on !== true || args.agent || !Number.isSafeInteger(args.since) || !seqOk(args.limit)) return base.read(args)
    const at = turn
    const { text, to } = await heldIn(args)
    let r
    try {
      r = await base.read(to ? { ...args, held_to: to } : args)
      if (to && Array.isArray(r?.messages)) {
        r = join(r, text)
        if (!whole(r)) {
          log(`ledger is short in ${args.room}, reading ${r.messages.length} row(s) again from the backend`)
          r = await base.read(args)
        }
      }
    } catch (e) {
      if (goneFrom(e)) { turn += 1; void guarded('drop', () => ledger.drop(args.room)) }
      throw e
    }
    await keep(args, r, at)
    return r
  }

  return {
    ...base,
    read,
    landed(room, messages) {
      if (dm.on === true && whole({ messages })) void guarded('write', () => ledger.land(room, messages))
    },
    forget() { turn += 1; void guarded('clear', () => ledger.clear()) },
  }
}
