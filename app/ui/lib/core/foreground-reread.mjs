import { READ_VISIBLE_POLL_MS } from '../chat/read-sync.mjs'
import { createReleasesRefresher } from '../update/releases.mjs'
import { createPacedQuery, wakeOnForeground } from './paced-query.mjs'

export function startForegroundReread({ screen, relogin, releases, loadReleases, syncReads, readPoll = false, resuming = () => false, every = setInterval, timers = {}, now }) {
  const reloginQuery = createPacedQuery({ run: () => relogin.onForeground(), now })
  const releasesRefresher = createReleasesRefresher({ getRel: () => releases, load: loadReleases, isForeground: () => screen.visible(), ...(now ? { now } : {}), ...timers })
  wakeOnForeground(screen, [reloginQuery, { wake: () => releasesRefresher.onForeground(true) }])
  screen.onVisibility(() => { if (!screen.visible()) releasesRefresher.onForeground(false) })
  if (readPoll) every(() => { if (screen.visible() && !resuming()) void syncReads() }, READ_VISIBLE_POLL_MS)
  return { releasesRefresher, reloginQuery }
}
