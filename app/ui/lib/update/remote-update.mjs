import { compareVersion } from '../device/presence.mjs'
import { latestVersionOn } from './releases.mjs'
import { plainNetwork } from '../notice/plain-errors.mjs'
import { updateFailText } from './update.mjs'
import { modernPageNames } from '../partner/partner-launch-ui.mjs'
import { sinceMs } from '../core/paced-query.mjs'
import { t } from '../i18n/t.mjs'

export const ACTIVE_POLL_MS = 15000
export const IDLE_POLL_MS = 300000
export const ACTIVE_GRACE_MS = 120000
export const POLL_MS = ACTIVE_POLL_MS

export function nextPollMs(mine, { hidden = false, requestedAt = 0, now = Date.now() } = {}) {
  const busy = Object.values(mine && typeof mine === 'object' ? mine : {}).some(u => u?.state === 'pending' || u?.state === 'taken')
    || (requestedAt > 0 && sinceMs(requestedAt, now) < ACTIVE_GRACE_MS)
  if (busy) return ACTIVE_POLL_MS
  return hidden ? null : IDLE_POLL_MS
}

export function mineFromStatus(res) {
  const out = {}
  for (const n of Array.isArray(res?.nodes) ? res.nodes : []) {
    if (!n || typeof n.id !== 'string' || !n.id) continue
    const u = n.update
    const ok = u && typeof u === 'object' && ['pending', 'taken', 'failed'].includes(u.state)
    out[n.id] = ok ? { state: u.state, detail: typeof u.detail === 'string' ? u.detail : '' } : null
  }
  return out
}

export const SITE_PLATFORM = '官網'
export const LINUX_PLATFORM = 'Linux'
export const latestFor = (releases, platform = '', feed = null) => {
  const site = latestVersionOn(releases?.entries, SITE_PLATFORM)
  const linux = String(platform ?? '').toLowerCase() === 'linux'
  const recorded = !linux || latestVersionOn(releases?.entries, LINUX_PLATFORM) === site ? site : ''
  if (!recorded || typeof feed?.version !== 'string') return recorded
  if (linux && feed.linux !== true) return ''
  return compareVersion(feed.version, recorded) < 0 ? feed.version : recorded
}
export function behindSiteLatest(version, releases, platform = '', feed = null) {
  const latest = latestFor(releases, platform, feed)
  return Boolean(latest) && compareVersion(version, latest) < 0
}

export function remoteUpdateButton({ mine, node, version, releases, platform = '', self = false, phone = false, localErr = '', feed = null, local }) {
  if (phone) return null
  if (self) return selfUpdateView(local)
  return remoteUpdateView(mine, node, behindSiteLatest(version, releases, platform, feed), localErr)
}

export function selfUpdateView({ phase, error } = {}) {
  if (phase === 'available') return { label: '更新', busy: false, tone: 'idle', title: '下載並安裝新版，完成後會自動重開' }
  if (phase === 'installing') return { label: '更新中…', busy: true, tone: 'busy', title: '正在下載、安裝，完成後會自動重開' }
  if (phase === 'failed') return { label: '更新失敗，重試', busy: false, tone: 'err', title: error || '更新失敗' }
  return null
}

const reportedFailText = raw => {
  const net = plainNetwork(raw)
  return net === raw ? updateFailText(raw) : net
}

export function remoteUpdateView(mine, node, outdated, localErr = '') {
  if (!outdated || !mine || !Object.hasOwn(mine, node)) return null
  const u = mine[node]
  if (u?.state === 'pending') return { label: '已送出更新要求', busy: true, tone: 'busy', title: '等對方的 ASN 下一次回報時就會開始更新' }
  if (u?.state === 'taken') return { label: '更新中…', busy: true, tone: 'busy', title: '對方正在下載、安裝，完成後會自動重開' }
  if (localErr) return { label: t('update.not_sent_retry'), busy: false, tone: 'err', title: localErr }
  if (u?.state === 'failed') return { label: '更新失敗，重試', busy: false, tone: 'err', title: u.detail ? reportedFailText(modernPageNames(u.detail)) : '對方更新失敗' }
  return { label: '更新', busy: false, tone: 'idle', title: '請這台設備自己下載、驗簽並安裝新版（不經 AI）' }
}
