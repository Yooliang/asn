import { COMMIT_VELOCITY, EDGE_RESIST } from './swipe-pager.mjs'

export const CLOSE_FRAC = 1 / 3
export const FLICK_WINDOW_MS = 100
export const FLICK_MIN_PX = 30
export const SETTLE_MS = 280
export const SETTLE_EASE = 'cubic-bezier(.2,.8,.3,1)'
export const OFFSCREEN_PAD = 48

export const dragShift = dy => (dy < 0 ? dy * EDGE_RESIST : dy)

export function releaseSpeed(samples, t, windowMs = FLICK_WINDOW_MS) {
  const recent = samples.filter(s => t - s.t <= windowMs)
  if (recent.length < 2) return 0
  const first = recent[0], last = recent.at(-1)
  const dt = last.t - first.t
  return dt > 0 ? (last.y - first.y) / dt : 0
}

export function sheetVerdict({ dy, height, speed }) {
  if (!(height > 0)) return 'back'
  if (dy >= height * CLOSE_FRAC) return 'close'
  if (speed >= COMMIT_VELOCITY && dy >= FLICK_MIN_PX) return 'close'
  return 'back'
}

const browserEnv = {
  now: () => performance.now(),
  reduced: () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches,
}

export function createSheetDrag({ height, busy = () => false, onShift = () => {}, onSettle = () => {}, env = browserEnv }) {
  const st = { id: null, y0: 0, dy: 0, samples: [] }
  const mine = e => st.id !== null && e.pointerId === st.id

  function down(e) {
    if (st.id !== null) return false
    if (e.pointerType === 'mouse' && e.button !== 0) return false
    if (e.isPrimary === false) return false
    Object.assign(st, { id: e.pointerId, y0: e.clientY, dy: 0, samples: [{ t: env.now(), y: e.clientY }] })
    e.currentTarget?.setPointerCapture?.(e.pointerId)
    e.stopPropagation?.()
    onShift(0, true)
    return true
  }

  function move(e) {
    if (!mine(e)) return
    e.stopPropagation?.()
    const dy = e.clientY - st.y0
    st.dy = dy
    st.samples.push({ t: env.now(), y: e.clientY })
    onShift(dragShift(dy), true)
  }

  function finish(verdict) {
    st.id = null
    st.samples = []
    onSettle(verdict, { reduced: env.reduced() })
  }

  function up(e) {
    if (!mine(e)) return
    e.stopPropagation?.()
    const t = env.now()
    st.dy = e.clientY - st.y0
    const speed = releaseSpeed([...st.samples, { t, y: e.clientY }], t)
    const verdict = busy() ? 'back' : sheetVerdict({ dy: st.dy, height: height(), speed })
    e.currentTarget?.releasePointerCapture?.(e.pointerId)
    finish(verdict)
  }

  function cancel(e) {
    if (!mine(e)) return
    e.stopPropagation?.()
    finish('back')
  }

  return { down, move, up, cancel, active: () => st.id !== null }
}
