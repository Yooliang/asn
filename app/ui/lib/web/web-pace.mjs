import { sinceMs } from '../core/paced-query.mjs'
import { CAUGHT_KINDS } from './web-resume.mjs'

export const PACE_EVENT = 'relay-pace'
export const PACE_SLOW = Object.freeze({ mail_ms: 10 * 60_000, for_ms: 150_000, pull: false })
export const RESUME_MS = 10 * 60_000
export const CAUGHT_MAIL_MS = 2 * 60 * 60_000
export const PACE_CAUGHT = Object.freeze({ ...PACE_SLOW, mail_ms: CAUGHT_MAIL_MS, resume_ms: RESUME_MS })
const NEWS_KEYS = ['changed', 'pending']
const newsPart = p => Object.fromEntries(NEWS_KEYS.filter(k => Array.isArray(p?.[k]) && p[k].length).map(k => [k, p[k].filter(x => typeof x === 'string')]))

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
  let caught = false
  let caughtTold = false
  const slowPace = () => (caught ? PACE_CAUGHT : PACE_SLOW)
  const send = p => {
    const news = newsPart(p)
    if (!Object.keys(news).length) return
    show(news)
    if (leading) tell(news)
  }
  const fresh = () => {
    const on = leading && slow && caught
    if (on && !caughtTold) send({ changed: [...CAUGHT_KINDS] })
    caughtTold = on
  }
  const apply = p => {
    const on = p.mail_ms !== null
    if (!on && !slow) return
    slow = on
    show(p)
  }
  const restore = pull => {
    caught = false
    caughtTold = false
    if (leading) tell(normal(pull))
    leading = false
    apply(normal(pull))
  }
  const shaken = () => { calmFrom = now(); restore(true) }
  return {
    joined() { listenFrom = now() },
    hear(p) {
      const news = newsPart(p)
      if (p?.mail_ms === undefined && p?.for_ms === undefined && Object.keys(news).length) { show(news); return }
      if (!(p?.mail_ms > 0)) apply(normal(p?.pull === true))
      else if (now() - listenFrom >= steadyMs) { caught = p.resume_ms > 0; apply(slowPace()) }
    },
    taken() { leading = true; restore(true) },
    ready() { if (calmFrom === null) { calmFrom = now(); beatAt = calmFrom } },
    retell() { if (slow) show(slowPace()) },
    slow: () => slow,
    leading: () => leading && slow,
    caught(on) {
      if (on === caught) return
      caught = on
      if (leading && slow) {
        tell(slowPace())
        show(slowPace())
      }
      fresh()
    },
    news(p) { if (caughtTold) send(p) },
    told: () => caughtTold,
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
      tell(slowPace())
      apply(slowPace())
      fresh()
    },
  }
}
