import { msgOf } from '../notice/plain-errors.mjs'

const seqOk = v => Number.isSafeInteger(v) && v > 0
export const ledgerLog = line => console.info('[ASN]', line)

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
    note(r) { if (r && typeof r === 'object') on = r.dm_rooms === true },
    get turn() { return turn },
    async held(book, range) {
      const r = await guarded('read', () => ledger.read(book, range))
      return span(r, 0, r?.missing?.length ? r.missing[0][0] - 1 : Infinity)
    },
    async heldTail(book) {
      const r = await guarded('read', () => ledger.read(book, { from: 1, to: Number.MAX_SAFE_INTEGER }))
      return span(r, r?.missing?.at(-1)?.[1] ?? 0, Infinity)
    },
    async take(at, book, page) {
      if (at !== turn) return
      const took = await guarded('write', () => ledger.take(book, page))
      if (took === false) ledgerLog(`ledger did not take ${page.messages.length} row(s) of ${book} after ${page.since}`)
    },
    land: (book, messages) => guarded('write', () => ledger.land(book, messages)),
    drop(book) { turn += 1; void guarded('drop', () => ledger.drop(book)) },
    forget() { turn += 1; void guarded('clear', () => ledger.clear()) },
  }
}
