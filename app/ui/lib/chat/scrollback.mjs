import { t } from '../i18n/t.mjs'
import { ROOM_KEEP_MAX } from '../mobile/mobile-rooms.mjs'

export const TOP_THRESHOLD = 120
export const REARM_DISTANCE = 240

export function wantsOlder({ top, state, armed = true, visible = true, hasLog = true, threshold = TOP_THRESHOLD }) {
  return Boolean(visible && hasLog && armed && !state && top <= threshold)
}

export const rearmed = (top, distance = REARM_DISTANCE) => top > distance

export const keepScroll = (prevTop, prevHeight, newHeight) => Math.max(0, prevTop + (newHeight - prevHeight))

export function olderNote(state, hasLog = true) {
  if (state === 'loading' && hasLog) return '載入更早的訊息…'
  if (state === 'failed') return hasLog ? '更早的訊息載不到。' : '這個對話的訊息載不到。'
  if (state === 'full' && hasLog) return t('chat.older_full', { n: ROOM_KEEP_MAX })
  if (state === 'done' && hasLog) return '沒有更早的訊息了（訊息保存 90 天）'
  return ''
}

export function startsLater(next, prev) {
  const a = next?.[0], b = prev?.[0]
  if (!a || !b) return false
  return Number.isInteger(a.seq) && Number.isInteger(b.seq) ? a.seq > b.seq : a.t > b.t
}
