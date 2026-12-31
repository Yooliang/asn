export const READ_AGAIN_MS = [2000, 8000]

export function createReadAgain({ read, waits = READ_AGAIN_MS, setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t?.unref?.(); return t }, clearTimer = t => clearTimeout(t) }) {
  let done = null
  const tries = new Map(), timers = new Map(), queued = new Set()
  const go = async id => { await read(id); done(id) }
  return {
    when(fn) { done = fn },
    busy(id) { if (done) queued.add(id) },
    ended(id, ok) {
      if (!done) return
      clearTimer(timers.get(id))
      timers.delete(id)
      if (ok) tries.delete(id)
      if (queued.delete(id)) return void go(id)
      const n = tries.get(id) ?? 0
      if (ok || n >= waits.length) return void tries.delete(id)
      tries.set(id, n + 1)
      timers.set(id, setTimer(() => { timers.delete(id); void go(id) }, waits[n]))
    },
  }
}
