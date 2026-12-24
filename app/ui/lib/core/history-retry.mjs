export const HISTORY_RETRY_MS = [5_000, 15_000, 45_000, 120_000, 300_000]
export const HISTORY_FAIL_TEXT = '以前的訊息暫時讀不到。'

export function createHistoryRetry({ run, delays = HISTORY_RETRY_MS, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = t => clearTimeout(t) }) {
  const waiting = new Map()
  const drop = id => { clearTimer(waiting.get(id)?.timer); waiting.delete(id) }
  return {
    failed(id, { idle = false } = {}) {
      const times = idle ? 0 : waiting.get(id)?.times ?? 0
      drop(id)
      waiting.set(id, { times: times + 1, timer: setTimer(() => void run(id), delays[Math.min(times, delays.length - 1)]) })
    },
    done: drop,
    stop() { for (const id of [...waiting.keys()]) drop(id) },
  }
}
