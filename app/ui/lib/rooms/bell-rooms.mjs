import { sinceMs } from '../core/paced-query.mjs'

export const ROSTER_BELL_GAP_MS = 30_000
export const REFRESH_STUCK_MS = 5_000

export const NEWS_KINDS = Object.freeze({ launchers: ['launchers'], device_prefs: ['device_prefs'], chat_pins: ['chat_pins'], remote_update: ['remote_update'] })
export const ROOM_SEEN = 'room_seen'
const newsOf = kind => (Object.hasOwn(NEWS_KINDS, kind) ? NEWS_KINDS[kind] : null)

export function bellJobs(payload) {
  const kind = typeof payload?.kind === 'string' ? payload.kind : ''
  if (kind === 'mail') return { mail: true, roster: false, rest: false, changed: [] }
  if (kind === 'roster') return { mail: false, roster: true, rest: false, changed: [] }
  if (kind === 'room' || kind === ROOM_SEEN) return { mail: false, roster: false, rest: false, changed: [] }
  const news = newsOf(kind)
  if (news) return { mail: false, roster: false, rest: false, changed: [...news] }
  return { mail: true, roster: true, rest: true, changed: [] }
}

export function createRoomBellGate({ refresh, take = null, counter = null, now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = t => clearTimeout(t) }) {
  let lastAt = -Infinity
  let pending = null
  let running = null
  const pull = () => {
    if (running !== null && sinceMs(running.at, now()) < REFRESH_STUCK_MS) { running.again = true; return }
    const mine = { at: now(), again: false }
    const done = refresh()
    if (typeof done?.finally !== 'function') return
    running = mine
    void done.finally(() => {
      if (running === mine) running = null
      if (mine.again) pull()
    })
  }
  const cancel = () => { if (pending !== null) { clearTimer(pending); pending = null } }
  return {
    pull,
    noteRefresh() { lastAt = now(); cancel() },
    ring(payload) {
      const kind = typeof payload?.kind === 'string' ? payload.kind : ''
      counter?.hit(`bell:${kind || 'none'}`)
      if (kind === 'mail' || newsOf(kind)) return
      if (kind === 'room' && take !== null && Array.isArray(payload.rooms)) { take(payload.rooms); return }
      if (kind === 'roster') {
        const wait = Math.min(lastAt + ROSTER_BELL_GAP_MS - now(), ROSTER_BELL_GAP_MS)
        if (wait > 0) {
          if (pending === null) pending = setTimer(() => { pending = null; pull() }, wait)
          return
        }
      }
      pull()
    },
  }
}
