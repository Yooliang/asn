import { isPartnerId } from '../partner-id.mjs'
import { liveScreenOf } from './partner-state.mjs'

const CODE_STATUS = Object.freeze({ b: 'busy', i: 'idle', w: 'waiting' })
const SWAPPABLE = new Set(['online', 'busy', 'away', 'maybe_stuck'])

const stillStuck = f => f.status === 'maybe_stuck' || f.fromPresence !== true
const entryOf = f => (stillStuck(f) ? f.stateEntry : { ...f.stateEntry, progress_at: null })

const codeOf = (presence, f) => {
  if (presence?.joined !== true || !presence.by_node || typeof presence.by_node !== 'object') return null
  const mine = presence.by_node[f.node]
  if (!mine || typeof mine !== 'object') return null
  const code = Object.prototype.hasOwnProperty.call(mine, f.partnerId) ? mine[f.partnerId] : null
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(CODE_STATUS, code) ? CODE_STATUS[code] : null
}

export function overlayPresence(friends, selfNode, presence, now = Date.now()) {
  let next = null
  for (const [id, f] of friends) {
    if (!isPartnerId(f.partnerId) || f.node === selfNode || f.cloudNode || f.panel) continue
    const listed = f.backendStatus ?? f.status
    const code = SWAPPABLE.has(listed) ? codeOf(presence, f) : null
    const want = code ? liveScreenOf({ ...entryOf(f), status: code }, now) : null
    let to = null
    if (want) {
      if (f.status !== want.status || (f.needsInput === true) !== want.needsInput || f.fromPresence !== true) to = { ...f, ...want, fromPresence: true }
    } else if (f.fromPresence === true) {
      const { fromPresence, ...rest } = f
      to = { ...rest, status: listed, needsInput: f.backendNeedsInput === true }
    }
    if (!to) continue
    next ??= new Map(friends)
    next.set(id, to)
  }
  return next
}
