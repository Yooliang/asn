import { sinceMs } from '../core/paced-query.mjs'

export const PACE_EVENT = 'relay-pace'
export const PACE_SLOW = Object.freeze({ mail_ms: 10 * 60_000, for_ms: 150_000, pull: false })

export const LIST_SLOW_MS = 5 * 60_000
export const withList = (p, bellUp) => (p.mail_ms > 0 && bellUp ? { ...p, list_ms: LIST_SLOW_MS } : p)

const normal = pull => ({ mail_ms: null, for_ms: 0, pull })

export function createWebPace({ steadyMs, now, show, tell }) {
  let listenFrom = now()
  let calmFrom = null
  let beatAt = 0
  let unanswered = false
  let leading = false
  let slow = false
  const apply = p => {
    const on = p.mail_ms !== null
    if (!on && !slow) return
    slow = on
    show(p)
  }
  const restore = pull => {
    if (leading) tell(normal(pull))
    leading = false
    apply(normal(pull))
  }
  const shaken = () => { calmFrom = now(); restore(true) }
  return {
    joined() { listenFrom = now() },
    hear(p) {
      if (!(p?.mail_ms > 0)) apply(normal(p?.pull === true))
      else if (now() - listenFrom >= steadyMs) apply(PACE_SLOW)
    },
    taken() { leading = true; restore(true) },
    ready() { if (calmFrom === null) { calmFrom = now(); beatAt = calmFrom } },
    retell() { if (slow) show(PACE_SLOW) },
    slow: () => slow,
    lost(pull = true) { calmFrom = null; unanswered = false; restore(pull) },
    sent(frame) {
      if (frame?.t !== 'ping') return
      if (unanswered && calmFrom !== null) shaken()
      unanswered = true
    },
    heard(frame) {
      if (frame?.t !== 'pong') return
      unanswered = false
      if (calmFrom === null) return
      if (sinceMs(beatAt, now()) > PACE_SLOW.for_ms) shaken()
      beatAt = now()
      if (beatAt - calmFrom < steadyMs) return
      leading = true
      tell(PACE_SLOW)
      apply(PACE_SLOW)
    },
  }
}
