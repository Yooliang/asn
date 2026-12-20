import { isPartnerId } from '../partner-id.mjs'

const CODE_STATUS = Object.freeze({
  b: { status: 'busy', needsInput: false },
  i: { status: 'online', needsInput: false },
  w: { status: 'away', needsInput: true },
})
const SWAPPABLE = new Set(['online', 'busy', 'away'])

const codeOf = (presence, f) => {
  if (presence?.joined !== true || !presence.by_node || typeof presence.by_node !== 'object') return null
  const mine = presence.by_node[f.node]
  if (!mine || typeof mine !== 'object') return null
  const code = Object.prototype.hasOwnProperty.call(mine, f.partnerId) ? mine[f.partnerId] : null
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(CODE_STATUS, code) ? CODE_STATUS[code] : null
}

export function overlayPresence(friends, selfNode, presence) {
  let next = null
  for (const [id, f] of friends) {
    if (!isPartnerId(f.partnerId) || f.node === selfNode || f.cloudNode || f.panel) continue
    const listed = f.backendStatus ?? f.status
    const want = SWAPPABLE.has(listed) ? codeOf(presence, f) : null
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
