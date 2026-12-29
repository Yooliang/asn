import { LINK_VERSION } from '../link/link-core.mjs'
import { getLocal, setLocal } from '../settings/local-prefs.mjs'
import { ringOf } from './web-bell.mjs'

export const RESUME_CURSOR_KEY = 'asnResumeCursor'
export const RESUME_VERSION = 1
export const RESUME_PAGES_MAX = 20
export const BODY_FORMAT = 1

const CONTROL = new Set(['ping', 'pong', 'hello', 'res', 'fallback', 'replaced'])
const isRow = v => typeof v === 'object' && v !== null && !Array.isArray(v)
const isSeq = v => Number.isSafeInteger(v) && v >= 0
const rowsOf = (v, ok) => (Array.isArray(v) && v.length > 0 && v.every(m => isRow(m) && ok(m)) ? v : null)
const mailOf = v => rowsOf(v, m => typeof m.id === 'string' && m.id !== '')
const roomsOf = v => rowsOf(v, r => typeof r.room === 'string' && r.room !== '' && rowsOf(r.messages, m => isSeq(m.seq)) !== null)

export function newsOf(raw) {
  const { kind } = ringOf(raw?.kind)
  const mail = kind === 'mail' ? mailOf(raw.mail) : null
  const rooms = kind === 'room' ? roomsOf(raw.rooms) : null
  return { kind, ...(mail ? { mail } : {}), ...(rooms ? { rooms } : {}) }
}

export function newsOfFrame(frame) {
  if (frame.fmt !== BODY_FORMAT || !isRow(frame.b)) return ringOf(frame.kind)
  if (frame.a === 'inbox') return newsOf({ kind: frame.kind, mail: frame.b.messages })
  if (frame.a === 'room_read') return newsOf({ kind: frame.kind, rooms: [{ ...frame.b, room: frame.q?.room }] })
  return ringOf(frame.kind)
}

export function createResumeStore({ node, storage, log }) {
  const load = () => {
    const text = getLocal(RESUME_CURSOR_KEY, storage)
    if (!text) return null
    try {
      const saved = JSON.parse(text)
      return saved?.node === node && isRow(saved.rooms) && Object.values(saved.rooms).every(isSeq) ? saved.rooms : null
    } catch (e) { log('[ASN]', `補漏的游標讀不懂，從頭記：${e?.name ?? 'Error'}`); return null }
  }
  const save = rooms => { setLocal(RESUME_CURSOR_KEY, JSON.stringify({ node, rooms }), storage) }
  return {
    load,
    save,
    raise(rooms) {
      const had = load() ?? {}
      save(Object.fromEntries(Object.entries(rooms).map(([room, seq]) => [room, Math.max(seq, had[room] ?? 0)])))
    },
    advance(list) {
      const rooms = load()
      if (!rooms) return
      for (const { room, messages } of list) for (const { seq } of messages) if (seq === rooms[room] + 1) rooms[room] = seq
      save(rooms)
    },
  }
}

export const SCREEN_KIND = Object.freeze({ device_prefs: 'device_order', chat_pins: 'pins' })
export const CAUGHT_KINDS = Object.freeze(['roster', 'rooms', 'launchers', 'device_order', 'pins', 'projects', 'accounts'])
const screenKind = k => SCREEN_KIND[k] ?? k
const words = v => (Array.isArray(v) ? v.filter(k => typeof k === 'string') : [])

export function createMarks() {
  const marks = {}
  return {
    sent: () => ({ ...marks }),
    take(got) {
      if (!isRow(got?.changed)) return { full: false, caught: false, changed: [], pending: [] }
      const changed = Object.entries(got.changed).filter(([, v]) => typeof v === 'string')
      for (const [k, v] of changed) marks[k] = v
      const unsure = words(got.unsure)
      const pending = isRow(got.pending) ? Object.keys(got.pending).filter(k => got.pending[k] === true) : []
      const known = words(got.known).map(screenKind)
      const full = CAUGHT_KINDS.every(k => known.includes(k))
      return {
        full,
        caught: full && unsure.length === 0,
        changed: [...new Set([...changed.map(([k]) => k), ...unsure].map(screenKind))],
        pending: pending.map(screenKind),
      }
    },
  }
}

export function createResume({ backend, store, deliver, extras = () => ({}), answered = () => {} }) {
  let mailAt = null
  const seed = async () => {
    const list = (await backend.call('room_list'))?.rooms
    if (!Array.isArray(list)) throw new Error('群組清單的格式不對')
    const rooms = Object.fromEntries(list.filter(r => typeof r?.id === 'string' && isSeq(r.last_seq)).map(r => [r.id, r.last_seq]))
    store.save(rooms)
    return rooms
  }
  return async (alive, again = false) => {
    const known = store.load()
    let cursor = { v: RESUME_VERSION, mail: again ? mailAt : null, rooms: known ?? await seed() }
    for (let page = 0; page < RESUME_PAGES_MAX; page += 1) {
      if (!alive()) return
      const got = await backend.call('resume', { body: { cursor, ...(page === 0 ? extras() : {}) } })
      if (!alive()) return
      if (got?.v !== RESUME_VERSION || !Array.isArray(got.mail) || !Array.isArray(got.rooms) || !isRow(got.cursor?.rooms)) throw new Error('補漏的回應格式不對')
      if (page === 0) answered(got)
      if (got.mail.length) deliver(newsOf({ kind: 'mail', mail: got.mail }))
      if (got.rooms.length) deliver(newsOf({ kind: 'room', rooms: got.rooms.filter(r => r?.messages?.length) }))
      cursor = got.cursor
      mailAt = cursor.mail ?? mailAt
      store.raise(cursor.rooms)
      if (got.has_more === true) continue
      if (!known) deliver({ kind: 'room' })
      return
    }
    throw new Error(`補漏拉了 ${RESUME_PAGES_MAX} 批還沒完`)
  }
}

export function createResumeGate({ resume, pass, resynced, onFail, onReady = () => {} }) {
  let round = 0
  let held = null
  let passing = null
  const forward = frame => { passing = frame; pass(frame) }
  const release = () => {
    const rows = held
    held = null
    while (rows.length && held === null) forward(rows.shift())
    if (held !== null) held.unshift(...rows)
  }
  return {
    async start(gap = false) {
      round += 1
      const mine = round
      const alive = () => mine === round
      const until = gap ? passing?.seq : null
      held ??= []
      try { await resume(alive) } catch (e) { if (alive()) onFail(e) }
      if (!alive()) return
      if (Number.isSafeInteger(until)) resynced(until)
      release()
      if (held === null) onReady()
    },
    receive(frame) {
      if (held !== null && frame?.v === LINK_VERSION && !CONTROL.has(frame.t)) held.push(frame)
      else forward(frame)
    },
    reset() { round += 1; held = null },
  }
}
