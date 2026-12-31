import { LEDGER_LIMITS, ledgerScan } from '../link/inbox-ledger.mjs'
import { createMemoryLedger } from '../link/ledger-memory.mjs'
import { msgOf } from '../notice/plain-errors.mjs'
import { accountOfToken, loginOfToken } from './web-session.mjs'

const KEEP_MS = LEDGER_LIMITS.archive_days * 86400000
const DONE = Promise.resolve()

let vault = null
export function setWebVault(next) { vault = next }

function loginIn(session) {
  try { return [accountOfToken(session.token()), loginOfToken(session.token())].join('/') } catch (e) {
    console.info('[ASN]', `ledger owner unreadable, treating it as someone else: ${msgOf(e)}`)
    return null
  }
}

export function forgetOnLeave(session, forget) {
  let who = loginIn(session)
  return session.onChange(() => {
    const now = loginIn(session)
    if (now !== null && now === who) return
    who = now
    forget()
  })
}

const recent = (rows, now) => {
  const first = rows.findIndex(r => r.k === 'msg' && r.at_ms > now - KEEP_MS)
  return first < 0 ? [] : rows.slice(first)
}

function rowsIn(text) {
  const r = ledgerScan({ lines: text.split('\n') })
  if (r.bad.length || r.repeated.length || r.holes.length) throw new Error('rows do not line up')
  return r.rows
}

const shapeOf = rows => {
  const msgs = rows.filter(r => r.k === 'msg').length, last = rows.at(-1)
  return [rows[0]?.seq, last?.to ?? last?.seq, msgs, rows.filter(r => r.unseen).length].join()
}

export function createWebLedger({ keep, shelf = () => vault, now = Date.now } = {}) {
  const memory = createMemoryLedger({ keep })
  const ready = new Map(), shapes = new Map(), pairs = new Map()

  async function bring(book, still) {
    const text = await shelf()?.load(`book:${book}`)
    if (!text || !still()) return
    try {
      const rows = recent(rowsIn(text), now())
      memory.fill(book, rows)
      shapes.set(book, shapeOf(rows))
    } catch (e) {
      console.info('[ASN]', `web ledger of ${book} could not be used, starting over: ${msgOf(e)}`)
      await shelf()?.drop(`book:${book}`)
    }
  }
  const readyOf = book => {
    if (!ready.has(book)) {
      const mine = DONE.then(() => bring(book, () => ready.get(book) === mine))
      ready.set(book, mine)
    }
    return ready.get(book)
  }
  async function onceReady(book, run) {
    const mine = readyOf(book)
    await mine
    return ready.get(book) === mine ? run() : null
  }
  function keepBook(book, took) {
    const rows = memory.rows(book), shape = shapeOf(rows)
    if (took && shapes.get(book) !== shape) {
      shapes.set(book, shape)
      shelf()?.save(`book:${book}`, () => recent(rows, now()).map(r => JSON.stringify(r)).join('\n'))
    }
    return took
  }

  return {
    warm() { shelf()?.warm() },
    read: (book, range) => onceReady(book, () => memory.read(book, range)),
    take: (book, page) => onceReady(book, () => keepBook(book, memory.take(book, page))),
    land: (book, messages) => onceReady(book, () => keepBook(book, memory.land(book, messages))),
    roomOf: peer => shelf()?.load(`peer:${peer}`),
    pair(peer, room) {
      if (pairs.get(peer) === room) return
      pairs.set(peer, room)
      shelf()?.save(`peer:${peer}`, () => room)
    },
    drop(book) {
      ready.set(book, DONE)
      shapes.delete(book)
      memory.drop(book)
      return shelf()?.drop(`book:${book}`)
    },
    clear() {
      ready.clear()
      shapes.clear()
      pairs.clear()
      memory.clear()
      shelf()?.close()
    },
  }
}
