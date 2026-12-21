export const ROSTER_BELL_GAP_MS = 30_000

export function bellJobs(payload) {
  const kind = typeof payload?.kind === 'string' ? payload.kind : ''
  if (kind === 'mail') return { mail: true, roster: false, rest: false }
  if (kind === 'roster') return { mail: false, roster: true, rest: false }
  if (kind === 'room') return { mail: false, roster: false, rest: false }
  return { mail: true, roster: true, rest: true }
}

export function createRoomBellGate({ refresh, counter = null, now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = t => clearTimeout(t) }) {
  let lastAt = -Infinity
  let pending = null
  const cancel = () => { if (pending !== null) { clearTimer(pending); pending = null } }
  return {
    // 每次重抓群組清單開始時呼叫（不管什麼原因）：這次重抓已涵蓋還在等的名單門鈴
    noteRefresh() { lastAt = now(); cancel() },
    // payload＝relay-bell 事件的內容 {kind}；舊門鈴 kind 是 null
    ring(payload) {
      const kind = typeof payload?.kind === 'string' ? payload.kind : ''
      counter?.hit(`bell:${kind || 'none'}`)
      if (kind === 'mail') return
      if (kind === 'roster') {
        const wait = Math.min(lastAt + ROSTER_BELL_GAP_MS - now(), ROSTER_BELL_GAP_MS)   // 時鐘往回跳也最多等 30 秒
        if (wait > 0) {
          if (pending === null) pending = setTimer(() => { pending = null; refresh() }, wait)
          return
        }
      }
      refresh()
    },
  }
}
