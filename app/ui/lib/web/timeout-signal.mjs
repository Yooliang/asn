export function timeoutSignal(ms, { Signal = globalThis.AbortSignal, Controller = globalThis.AbortController, later = (fn, t) => globalThis.setTimeout(fn, t) } = {}) {
  if (typeof Signal?.timeout === 'function') return Signal.timeout(ms)
  const c = new Controller()
  later(() => c.abort(new DOMException('逾時', 'TimeoutError')), ms)
  return c.signal
}
