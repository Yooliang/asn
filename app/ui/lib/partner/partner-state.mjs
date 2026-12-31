import { RAW_STATUS, screenStatusOf } from './partner-status.mjs'
import { isPartnerId } from '../partner-id.mjs'
import { STUCK_SCREENS } from '../launch/stuck-screens.mjs'

export const PARTNER_STATES = Object.freeze(['idle', 'busy', 'waiting_user', 'maybe_stuck', 'held', 'offline', 'unknown'])

export const MAYBE_STUCK_AFTER_MS = 10 * 60 * 1000

export const SCREEN_TO_STATE = Object.freeze({
  online: 'idle',
  busy: 'busy',
  away: 'waiting_user',
  awaiting: 'waiting_user',
  offline: 'offline',
  running: 'unknown',
  unknown: 'unknown',
  stopped: 'held',
  'login-required': 'held',
  quota: 'held',
  unavailable: 'held',
  maybe_stuck: 'maybe_stuck',
})

export const STATE_TO_SCREEN = Object.freeze({
  idle: 'online',
  busy: 'busy',
  waiting_user: 'away',
  maybe_stuck: 'busy',
  offline: 'offline',
  unknown: 'unknown',
})

const ENGINE_VIA = 'engine'
const SCREEN_VIA = 'screen'

export const STATE_SOURCES = Object.freeze({
  'claude-plugin': Object.freeze({ engine: 'claude', via: ENGINE_VIA, tells: Object.freeze(['busy', 'waiting']) }),
  'claude-session': Object.freeze({ engine: 'claude', via: ENGINE_VIA, tells: Object.freeze(['busy', 'waiting']) }),
  'claude-screen': Object.freeze({ engine: 'claude', via: SCREEN_VIA, tells: Object.freeze(['waiting', 'held']) }),
  'codex-screen': Object.freeze({ engine: 'codex', via: SCREEN_VIA, tells: Object.freeze(['waiting']) }),
  'codex-app-server': Object.freeze({ engine: 'codex', via: ENGINE_VIA, tells: Object.freeze(['busy', 'held']) }),
  'codex-screen': Object.freeze({ engine: 'codex', via: SCREEN_VIA, tells: Object.freeze(['waiting']) }),
  'grok-screen': Object.freeze({ engine: 'grok', via: SCREEN_VIA, tells: Object.freeze(['busy', 'waiting']) }),
  'pi-registry': Object.freeze({ engine: 'pi', via: ENGINE_VIA, tells: Object.freeze(['busy']) }),
  'pi-screen': Object.freeze({ engine: 'pi', via: SCREEN_VIA, tells: Object.freeze(['waiting']) }),
  'acp-worker': Object.freeze({ engine: 'acp', via: ENGINE_VIA, tells: Object.freeze(['busy', 'waiting', 'held']) }),
  'muse-heartbeat': Object.freeze({ engine: 'muse', via: ENGINE_VIA, tells: Object.freeze(['busy', 'waiting']) }),
})

const SIGNAL_NEEDED = Object.freeze({ idle: 'busy', busy: 'busy', waiting_user: 'waiting', held: 'held' })

export const STATE_RECORD_KEYS = Object.freeze(['partnerId', 'state', 'source', 'engine', 'via', 'lastProgressAt', 'heldBy'])

const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k)

const reliableProgressAt = (at, now) => (Number.isFinite(at) && at > 0 && Number.isFinite(now) && at <= now ? at : null)

const sourceTells = (src, state) => !own(SIGNAL_NEEDED, state) || src.tells.includes(SIGNAL_NEEDED[state])

const pastStuckLine = (progressAt, now) => progressAt != null && now - progressAt > MAYBE_STUCK_AFTER_MS

function stateFrom(report, src, progressAt, now) {
  if (report.online === false) return { state: 'offline', heldBy: null }
  if (report.online !== true) return { state: 'unknown', heldBy: null }
  const raw = String(report.status ?? '').trim()
  if (!raw) return { state: 'unknown', heldBy: null }
  const screen = screenStatusOf(raw)
  const mapped = own(SCREEN_TO_STATE, screen) ? SCREEN_TO_STATE[screen] : 'unknown'
  if (!sourceTells(src, mapped)) return { state: 'unknown', heldBy: null }
  if (mapped === 'held') return { state: 'held', heldBy: screen }
  if (mapped === 'busy' && pastStuckLine(progressAt, now)) return { state: 'maybe_stuck', heldBy: null }
  return { state: mapped, heldBy: null }
}

export function partnerStateOf(report, now) {
  const partnerId = isPartnerId(report?.partnerId) ? report.partnerId : null
  const src = own(STATE_SOURCES, report?.source) ? STATE_SOURCES[report.source] : null
  if (partnerId && !src && report.online === false) return { partnerId, state: 'offline', source: null, engine: null, via: null, lastProgressAt: null, heldBy: null }
  if (!partnerId || !src) return { partnerId, state: 'unknown', source: null, engine: null, via: null, lastProgressAt: null, heldBy: null }
  const lastProgressAt = reliableProgressAt(report.lastProgressAt, now)
  const { state, heldBy } = stateFrom(report, src, lastProgressAt, now)
  return { partnerId, state, source: report.source, engine: src.engine, via: src.via, lastProgressAt, heldBy }
}

export const hasStateSource = entry => own(STATE_SOURCES, entry?.state_source) && isPartnerId(entry.partner_id)

export function liveScreenOf(entry, now) {
  if (!hasStateSource(entry)) return { status: screenStatusOf(entry?.status), needsInput: RAW_STATUS[entry?.status]?.needsInput === true }
  const { state, heldBy } = partnerStateOf(rosterEntryReport(entry, true), now)
  return { status: heldBy ?? STATE_TO_SCREEN[state], needsInput: state === 'waiting_user' }
}

const CLAUDE_SCREEN = 'claude-screen'

const screenStatusOfDetail = detail => (typeof detail === 'string' ? STUCK_SCREENS.find(s => s.label === detail.trim())?.status ?? null : null)

const readsClaudeScreen = source => own(STATE_SOURCES, source) && STATE_SOURCES[source].engine === STATE_SOURCES[CLAUDE_SCREEN].engine && STATE_SOURCES[source].via === ENGINE_VIA

const OTHER_SCREENS = Object.freeze({ 'codex-app-server': 'codex-screen', 'pi-registry': 'pi-screen' })

function screenReport(entry) {
  const status = screenStatusOfDetail(entry?.detail)
  if (!status) return null
  if (readsClaudeScreen(entry.state_source)) return { source: CLAUDE_SCREEN, status }
  const other = own(OTHER_SCREENS, entry.state_source) && status === 'waiting' && entry.status === 'busy'
  return other ? { source: OTHER_SCREENS[entry.state_source], status } : null
}

export const rosterEntryReport = (entry, online) => ({ partnerId: entry?.partner_id, source: entry?.state_source, online, status: entry?.status, ...screenReport(entry) })
