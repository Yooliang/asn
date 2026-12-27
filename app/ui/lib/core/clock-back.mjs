const JITTER_MS = 1_000
const NESTED = Object.freeze(['click', 'dblclick', 'contextmenu', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'keydown', 'input', 'change', 'submit'])

export function neverBack(now) {
  let last = -Infinity, shift = 0
  return () => {
    const raw = now()
    if (raw + shift < last) shift = last - raw
    return (last = raw + shift)
  }
}

export function createClockBack({ now = () => Date.now(), mono = () => performance.now() } = {}) {
  let ahead = now() - mono(), until = -Infinity
  return () => {
    const at = now(), passed = mono(), gap = at - passed
    if (ahead - gap > JITTER_MS) {
      until = Math.max(until, ahead + passed)
      ahead = gap
    }
    ahead = Math.max(ahead, gap)
    return at <= until
  }
}

export function keepHandlersOnClockBack(target, clock) {
  const back = createClockBack(clock)
  for (const type of NESTED) target.addEventListener(type, e => { if (back()) e._vts = Infinity }, true)
}
