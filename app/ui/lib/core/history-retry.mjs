export const HISTORY_RETRY_MS = [5_000, 15_000, 45_000, 120_000, 300_000]

export function createHistoryRetry({ run, delays = HISTORY_RETRY_MS, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = t => clearTimeout(t) }) {
  const waiting = new Map()
  const drop = id => { clearTimer(waiting.get(id)?.timer); waiting.delete(id) }
  return {
    failed(id, { idle = false } = {}) {
      const last = idle ? null : waiting.get(id)
      const step = last ? last.step + (last.fired ? 1 : 0) : 0
      drop(id)
      const w = { step, fired: false }
      w.timer = setTimer(() => { w.fired = true; void run(id) }, delays[Math.min(step, delays.length - 1)])
      waiting.set(id, w)
    },
    done: drop,
    stop() { for (const id of [...waiting.keys()]) drop(id) },
  }
}
