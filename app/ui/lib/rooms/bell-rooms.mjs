export const ROSTER_BELL_GAP_MS = 30_000

export function bellJobs(payload) {
  const kind = typeof payload?.kind === 'string' ? payload.kind : ''
  if (kind === 'mail') return { mail: true, roster: false, rest: false }
  if (kind === 'roster') return { mail: false, roster: true, rest: false }
  if (kind === 'room') return { mail: false, roster: false, rest: false }
  return { mail: true, roster: true, rest: true }
}

export function createRoomBellGate({ refresh, take = refresh, counter = null, now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = t => clearTimeout(t) }) {
  let lastAt = -Infinity
  let pending = null
  const cancel = () => { if (pending !== null) { clearTimer(pending); pending = null } }
  return {
    noteRefresh() { lastAt = now(); cancel() },
    ring(payload) {
      const kind = typeof payload?.kind === 'string' ? payload.kind : ''
      counter?.hit(`bell:${kind || 'none'}`)
      if (kind === 'mail') return
      if (kind === 'room' && Array.isArray(payload.rooms)) { take(payload.rooms); return }
      if (kind === 'roster') {
        const wait = Math.min(lastAt + ROSTER_BELL_GAP_MS - now(), ROSTER_BELL_GAP_MS)
        if (wait > 0) {
          if (pending === null) pending = setTimer(() => { pending = null; refresh() }, wait)
          return
        }
      }
      refresh()
    },
  }
}
