import { msgOf } from '../notice/plain-errors.mjs'

const seqOk = v => Number.isSafeInteger(v) && v > 0
const ledgerLog = line => console.info('[ASN]', line)
const hasText = m => typeof m?.body === 'string'
export const whole = r => Array.isArray(r?.messages) && r.messages.every(hasText)

export async function readHeld({ book, held, ask, textOf }) {
  const r = await ask(held)
  if (!held || !Array.isArray(r?.messages)) return r
  const filled = { ...r, messages: r.messages.map(m => { const body = hasText(m) ? null : textOf(m); return typeof body === 'string' ? { ...m, body } : m }) }
  if (whole(filled)) return filled
  ledgerLog(`ledger is short in ${book}, reading ${r.messages.length} row(s) again from the backend`)
  return await ask(null)
}

function span(r, after, upto) {
  const text = new Map((r?.messages ?? []).filter(m => seqOk(m?.seq) && m.seq > after && m.seq <= upto && typeof m.msg?.body === 'string').map(m => [m.seq, m.msg.body]))
  const seqs = [...text.keys()]
  return { text, from: seqs[0] ?? 0, to: seqs.at(-1) ?? 0 }
}

export function createLedgerGate({ ledger }) {
  let turn = 0, on = false

  async function guarded(what, run) {
    try { return await run() } catch (e) { ledgerLog(`ledger ${what} failed, reading from the backend: ${msgOf(e)}`); return null }
  }

  return {
    get on() { return on },
    note(r) {
      if (!r || typeof r !== 'object') return
      const before = on
      on = r.dm_rooms === true
      if (on && !before) void guarded('open', () => ledger.warm?.())
    },
    get turn() { return turn },
    async heldHead(book, range) {
      const r = await guarded('read', () => ledger.read(book, range))
      return span(r, 0, r?.missing?.length ? r.missing[0][0] - 1 : Infinity)
    },
    async heldTail(book) {
      const r = await guarded('read', () => ledger.read(book, { from: 1, to: Number.MAX_SAFE_INTEGER }))
      const top = r?.messages?.at(-1)?.seq ?? 0
      return span(r, Math.max(0, ...(r?.missing ?? []).map(([, to]) => to).filter(to => to < top)), Infinity)
    },
    async take(at, book, page) {
      if (at !== turn) return
      const took = await guarded('write', () => ledger.take(book, page))
      if (took === false) ledgerLog(`ledger did not take ${page.messages.length} row(s) of ${book} after ${page.since}`)
    },
    land: (book, messages) => guarded('write', () => ledger.land(book, messages)),
    roomOf: peer => guarded('read', () => ledger.roomOf?.(peer)),
    pair: (peer, room) => guarded('write', () => ledger.pair?.(peer, room)),
    drop(book) { turn += 1; void guarded('drop', () => ledger.drop(book)) },
    forget() { turn += 1; void guarded('clear', () => ledger.clear()) },
  }
}
