import { createSyncLoop } from './sync-loop.mjs'

export const MAX_SEND = 3
export const COOLDOWN_RETRY_MS = 2500
export const PUSH_DEBOUNCE_MS = 1500
export const PULL_EVERY_MS = 120_000

const realWait = schedule => ms => new Promise(r => schedule(r, ms))

export async function syncMergedOnce({ kind, getLocal, api, wait, maxSend = MAX_SEND, cooldownMs = COOLDOWN_RETRY_MS }) {
  const { field, normalize, merge, canon, isEmpty, toBody } = kind
  const read = r => (r?.[field] ? normalize(r[field]) : null)
  let remote = read(await api.get())
  let sent = 0, cooldowns = 0
  while (sent < maxSend) {
    const local = normalize(getLocal())
    if (!remote && isEmpty(local)) return { status: 'noop', sent }
    const merged = remote ? merge(local, remote) : local
    if (remote && canon(merged) === canon(remote)) return { status: 'noop', state: remote, sent }
    sent++
    const r = await api.set(toBody(merged, remote ? remote.rev + 1 : Math.max(1, local.rev)))
    if (r?.too_large) return { status: 'toolarge', sent }
    if (r?.rate_limited) {
      sent--
      if (++cooldowns > maxSend) return { status: 'gaveup', sent }
      await wait(cooldownMs)
      continue
    }
    const back = read(r)
    if (!back) return { status: 'gaveup', sent }
    if (!r.stale) return { status: 'synced', state: back, sent }
    remote = back
  }
  return { status: 'gaveup', sent }
}

export const ownerChanged = ({ getOwner, setOwner, forget }) => r => {
  if (typeof r?.owner !== 'string' || !r.owner) return false
  const before = getOwner()
  setOwner(r.owner)
  if (!before || before === r.owner) return false
  forget()
  return true
}

export function createMergeSync({ kind, getLocal, setLocal, api, canSync = async () => true, schedule = setTimeout, clear = clearTimeout, wait = realWait(schedule), debounceMs = PUSH_DEBOUNCE_MS, everyMs = PULL_EVERY_MS, paceMs, now, onError = () => {}, onResult = () => {}, shown = null, onVisible = () => {} }) {
  const { merge, canon } = kind
  let lastCanon = canon(getLocal()), busy = false, again = false
  const { st, start, stop, wake } = createSyncLoop({ schedule, clear, everyMs, paceMs, now, pull: run, shown, onVisible })
  async function run() {
    if (st.stopped) return
    if (busy) { again = true; return }
    busy = true
    try {
      if (!(await canSync())) return
      const startCanon = canon(getLocal())
      const r = await syncMergedOnce({ kind, getLocal, api, wait })
      if (r.state) {
        const cur = getLocal(), changed = canon(cur) !== startCanon
        setLocal(changed ? merge(cur, r.state) : r.state)
        if (changed) again = true
      }
      lastCanon = canon(getLocal())
      onResult(r)
    } catch (e) { onError(e) } finally {
      busy = false
      if (again && !st.stopped) { again = false; requestPush() }
    }
  }
  function requestPush() {
    if (st.stopped || st.timer) return
    st.timer = schedule(() => { st.timer = null; void run() }, debounceMs)
  }
  function noteLocal() {
    const c = canon(getLocal())
    if (c === lastCanon) return
    lastCanon = c
    requestPush()
  }
  return { start, stop, wake, run, noteLocal, requestPush }
}
