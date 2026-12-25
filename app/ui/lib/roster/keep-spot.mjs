const PARTS = '.buddy, .room-btn, [aria-expanded]'
const HALF_PX = 0.5

const middle = nums => nums.sort((a, b) => a - b)[nums.length >> 1]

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

export function spotShift(spots, topOf) {
  const moves = spots.map(s => (s.el.isConnected ? topOf(s.el) - s.top : null))
  if (!moves.length || moves[0] !== null && Math.abs(moves[0]) < HALF_PX) return 0
  const kept = moves.filter(m => m !== null)
  if (kept.length * 2 < moves.length) return 0
  const by = middle([...kept])
  return kept.filter(m => Math.abs(m - by) < HALF_PX).length * 2 > moves.length ? by : 0
}

export const keepSpot = {
  mounted(box) { box.style.overflowAnchor = 'none' },
  beforeUpdate(box) { box.__spots = spotsIn(box) },
  updated(box) {
    const top = box.getBoundingClientRect().top
    const by = spotShift(box.__spots ?? [], el => el.getBoundingClientRect().top - top)
    box.__spots = null
    if (Math.abs(by) >= HALF_PX) box.scrollTop += by
  },
}
