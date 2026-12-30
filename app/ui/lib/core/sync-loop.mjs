import { sinceMs } from './paced-query.mjs'

export const SYNC_SLOW_MS = 10 * 60_000
const EARLY_MS = 5_000

export function createSyncLoop({ schedule, clear, everyMs, paceMs = ms => ms, now = () => Date.now(), pull, shown = null, onVisible = () => {} }) {
  const st = { stopped: false, timer: null, poll: null }
  let missed = false
  let at = -Infinity
  async function tick() {
    at = now()
    if (!shown) { void pull(); return }
    missed = false
    const on = await shown()
    if (st.stopped) return
    if (!on) { missed = true; return }
    void pull()
  }
  const slowed = () => paceMs(everyMs) > everyMs
  const waiting = () => slowed() && sinceMs(at, now()) < paceMs(everyMs) - EARLY_MS
  const again = () => { if (!waiting()) void tick(); arm() }
  const arm = () => { st.poll = schedule(again, everyMs) }
  const late = () => missed || (slowed() && sinceMs(at, now()) >= everyMs)
  onVisible(async () => {
    if (!shown || !late() || st.stopped) return
    const on = await shown()
    if (st.stopped || !late() || !on) return
    missed = false
    at = now()
    void pull()
  })
  function start() {
    st.stopped = false
    at = now()
    void pull()
    arm()
  }
  function wake() {
    if (st.poll === null) return
    clear(st.poll)
    void tick()
    arm()
  }
  function stop() { st.stopped = true; missed = false; if (st.timer) clear(st.timer); if (st.poll) clear(st.poll); st.timer = st.poll = null }
  return { st, start, stop, wake }
}
