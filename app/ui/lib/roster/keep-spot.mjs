const PARTS = '.buddy, .room-btn, [aria-expanded]'
const HALF_PX = 0.5

function inOrder(rows) {
  const best = []
  for (const row of rows) {
    const before = best.filter(run => run.at(-1).now < row.now).reduce((a, b) => (b.length > a.length ? b : a), [])
    best.push([...before, row])
  }
  return best.reduce((a, b) => (b.length > a.length ? b : a), [])
}

export function spotsIn(box) {
  if (!(box.scrollTop > 0)) return []
  const view = box.getBoundingClientRect()
  const spots = []
  for (const el of box.querySelectorAll(PARTS)) {
    const r = el.getBoundingClientRect()
    if (r.height && r.bottom > view.top && r.top < view.bottom) spots.push({ el, top: r.top - view.top })
  }
  return spots
}

export function spotShift(spots, topOf, height) {
  const rows = spots.filter(s => s.el.isConnected).map(s => ({ el: s.el, was: s.top, now: topOf(s.el) })).filter(r => r.now !== null)
  if (rows[0]?.el === spots[0]?.el && Math.abs(rows[0]?.now - rows[0]?.was) < HALF_PX) return 0
  const stayed = inOrder(rows)
  const seen = by => stayed.filter(r => r.now - by >= spots[0].top - HALF_PX && r.now - by < height).length
  const base = stayed.find(r => seen(r.now - r.was) * 2 > spots.length)
  return base ? base.now - base.was : 0
}

export const keepSpot = {
  mounted(box) { box.style.overflowAnchor = 'none' },
  beforeUpdate(box) { box.__spots = spotsIn(box) },
  updated(box) {
    const { top, bottom } = box.getBoundingClientRect()
    const topOf = el => { const r = el.getBoundingClientRect(); return r.height ? r.top - top : null }
    const by = spotShift(box.__spots ?? [], topOf, bottom - top)
    box.__spots = null
    if (Math.abs(by) >= HALF_PX) box.scrollTop += by
  },
}
