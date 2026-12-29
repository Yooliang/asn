import { t } from '../i18n/t.mjs'
import { vendorIconSvg } from '../roster/vendor-icons.mjs'

export const WIDGET_TICK_MS = 60_000
export const DRAG_FROM_PX = 4

const MINUTE = 60_000
const HOUR = 60 * MINUTE

export function readAgo(readAt, now) {
  if (!Number.isFinite(readAt)) return ''
  const past = Math.max(0, now - readAt)
  if (past < MINUTE) return t('widget.just_now')
  if (past < HOUR) return t('widget.minutes_ago', { count: Math.floor(past / MINUTE) })
  return t('widget.hours_ago', { count: Math.floor(past / HOUR) })
}

export const barWidth = cell => `${cell?.pct > 0 ? Math.max(cell.pct, 3) : 0}%`

export const rowsOfVendor = (view, vendor) => (view?.all ?? []).filter(r => r.vendor === vendor)

const INK = '<style>svg{color:#22252a}@media (prefers-color-scheme:dark){svg{color:#eef0ee}}</style>'
const pictures = new Map()
export function vendorPicture(vendor) {
  if (!pictures.has(vendor)) {
    const svg = vendorIconSvg(vendor).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ').replace('>', `>${INK}`)
    pictures.set(vendor, `data:image/svg+xml,${encodeURIComponent(svg)}`)
  }
  return pictures.get(vendor)
}

export function noteOf({ failed, view }) {
  if (!view) return failed ? t('widget.failed') : t('widget.waiting')
  if (failed) return t('widget.failed')
  return view.all.length ? '' : t('widget.empty')
}

export function createDragOrClick({ drag, click, from = DRAG_FROM_PX }) {
  let start = null
  return {
    down: e => { start = e.button === 0 ? { x: e.screenX, y: e.screenY } : null },
    move: e => {
      if (!start || Math.hypot(e.screenX - start.x, e.screenY - start.y) < from) return
      start = null
      drag()
    },
    up: () => {
      if (!start) return
      start = null
      click()
    },
    cancel: () => { start = null },
  }
}
