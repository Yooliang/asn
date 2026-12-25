export const LEFT_CHECK_MS = 2000
export const LEFT_CHECKS = 30
export const LEFT_CLOSED_TEXT = '對話視窗關掉了，請再選一次'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

export function createLeftWatch({ isOpen, say, wait = pause }) {
  const waiting = new Map()
  const tell = id => {
    const job = waiting.get(id)
    waiting.delete(id)
    if (job?.names.length) say(id, job.names.join('、'))
  }
  function arrived(id, names) {
    const job = { names: Array.isArray(names) ? names.map(String) : [] }
    waiting.set(id, job)
    return async () => {
      for (let i = 0; job.names.length && i < LEFT_CHECKS; i++) {
        await wait(LEFT_CHECK_MS)
        if (waiting.get(id) !== job) return
        if (!(await isOpen(id))) { tell(id); return }
      }
      if (waiting.get(id) === job) waiting.delete(id)
    }
  }
  return { arrived, reopened: tell }
}
