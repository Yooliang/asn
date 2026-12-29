import { sinceMs } from '../core/paced-query.mjs'
import { createLinkPace } from '../link/link-line.mjs'
export { PACE_SLOW } from '../link/link-line.mjs'

export const PACE_EVENT = 'relay-pace'

export const LIST_SLOW_MS = 5 * 60_000
export const withList = (p, bellUp) => (p.mail_ms > 0 && bellUp ? { ...p, list_ms: LIST_SLOW_MS } : p)

export const createWebPace = parts => createLinkPace({ since: sinceMs, ...parts })
