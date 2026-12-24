import { TIMED_OUT } from '../notice/plain-errors.mjs'

export function timeoutSignal(ms, { Signal = globalThis.AbortSignal, Controller = globalThis.AbortController, later = (fn, t) => globalThis.setTimeout(fn, t) } = {}) {
  if (typeof Signal?.timeout === 'function') return Signal.timeout(ms)
  const c = new Controller()
  later(() => c.abort(new DOMException(TIMED_OUT, 'TimeoutError')), ms)
  return c.signal
}
