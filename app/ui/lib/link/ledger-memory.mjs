import { ledgerFill, ledgerHotRow, ledgerIntake } from './inbox-ledger.mjs'

const MEMORY_ROWS = 2000
const OWN = 'u:own'

const endOf = rows => { const last = rows.at(-1); return last ? (last.k === 'gap' ? last.to : last.seq) : 0 }

function hotRows(messages) {
  const rows = []
  for (const m of messages) {
    const r = ledgerHotRow({ views: { [OWN]: m } })
    if (!r.ok) return null
    rows.push(r.row)
  }
  return rows
}

export function createMemoryLedger({ keep = MEMORY_ROWS } = {}) {
  const books = new Map()
  const save = (book, rows) => { if (rows.length) books.set(book, rows.slice(-keep)) }

  return {
    rows: book => books.get(book) ?? [],
    fill: save,
    read(book, { from, to }) {
      const rows = books.get(book) ?? []
      const inside = rows.filter(r => (r.k === 'gap' ? r.to : r.seq) >= from && r.seq <= to)
      return {
        ok: true,
        messages: inside.filter(r => r.k === 'msg').map(r => ({ seq: r.seq, at_ms: r.at_ms, msg: r.msg, own: r.per[OWN] })),
        missing: [
          ...(rows.length && from < rows[0].seq ? [[from, Math.min(rows[0].seq - 1, to)]] : []),
          ...inside.filter(r => r.unseen === true).map(r => [Math.max(r.seq, from), Math.min(r.to, to)]),
        ],
      }
    },
    take(book, { since, messages, last_seq, full }) {
      const got = hotRows(messages)
      if (!got) return false
      const old = books.get(book) ?? []
      const rows = since > endOf(old) ? [] : old
      const filled = rows.length ? ledgerFill({ rows, member: OWN, since, got, last_seq, full }) : { ok: true, rows }
      if (!filled.ok) return false
      const fresh = ledgerIntake({ written_seq: endOf(rows), since, seen_from: 0, rows: got, last_seq, full })
      if (!fresh.ok) return false
      save(book, [...filled.rows, ...fresh.rows])
      return true
    },
    land(book, messages) {
      const rows = books.get(book), got = hotRows(messages)
      if (!rows || !got?.length) return false
      const fresh = ledgerIntake({ written_seq: endOf(rows), rows: got, last_seq: got.at(-1).seq, push: true })
      if (!fresh.ok || fresh.pull) return false
      save(book, [...rows, ...fresh.rows])
      return true
    },
    drop(book) { books.delete(book) },
    clear() { books.clear() },
  }
}
