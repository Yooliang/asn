import { sinceMs } from '../core/paced-query.mjs'
import { createLinkPace } from '../link/link-line.mjs'
import { WEB_KINDS } from './web-resume.mjs'
export { CAUGHT_MAIL_MS, PACE_CAUGHT, PACE_SLOW, RESUME_MS } from '../link/link-line.mjs'

export const PACE_EVENT = 'relay-pace'

export const LIST_SLOW_MS = 5 * 60_000
export const withList = (p, bellUp) => (p.mail_ms > 0 && bellUp ? { ...p, list_ms: LIST_SLOW_MS } : p)

export const createWebPace = parts => createLinkPace({ since: sinceMs, freshKinds: WEB_KINDS, ...parts })
