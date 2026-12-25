import { STUCK_SCREENS } from '../launch/stuck-screens.mjs'
import { fillName } from '../launch/stuck-where.mjs'
import { friendId } from '../partner-id.mjs'
export const NOTICE_POLL_MS = 15_000

const NOTICES = new Map(STUCK_SCREENS.filter(s => s.notice).map(s => [s.code, s.notice]))

export function noticeText(item) {
  const n = NOTICES.get(item?.code)
  if (!n || typeof item.name !== 'string' || !item.name) return null
  return { title: n.title, body: fillName(n.body, item.name) }
}

export function nextNotices(list, seen = new Set()) {
  const now = new Set(), fresh = [], still = []
  for (const item of Array.isArray(list) ? list : []) {
    const text = noticeText(item)
    if (!text) continue
    const key = `${item.code}\n${item.name}`
    now.add(key)
    if (seen.has(key)) { still.push(item); continue }
    fresh.push({ ...text, pid: item.partner_id, hideLogPath: true })
  }
  const gone = [...seen].filter(k => !now.has(k)).map(k => {
    const i = k.indexOf('\n')
    return { code: k.slice(0, i), name: k.slice(i + 1) }
  })
  return { fresh, still, seen: now, gone }
}

const VIEW_HINTS = new Map(STUCK_SCREENS.filter(s => s.hint).map(s => [s.code, s.hint]))
export function viewHint(list, name) {
  const hit = (Array.isArray(list) ? list : []).find(i => i?.name === name && VIEW_HINTS.has(i?.code))
  return hit ? VIEW_HINTS.get(hit.code) : ''
}

export const waitingChatId = (pid, node, friends) => {
  const id = friendId(node, pid)
  return friends.has(id) ? id : ''
}

export const noticeStillFor = (item, body) => noticeText(item)?.body === body

export function createPartnerNoticePoller({ fetch, show, onStill = null, onGone = null, intervalMs = NOTICE_POLL_MS, setTimer = setInterval }) {
  let seen = new Set()
  async function tick() {
    try {
      const r = nextNotices(await fetch(), seen)
      seen = r.seen
      r.fresh.forEach(show)
      r.still.forEach(i => onStill?.(i))
      r.gone.forEach(i => onGone?.(i))
    } catch {}
  }
  return { tick, start: () => setTimer(tick, intervalMs) }
}
