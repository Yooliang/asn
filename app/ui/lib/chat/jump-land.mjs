export const JUMP_LAND_LIMITS = { maxFrames: 180, minFrames: 18, stableFrames: 3, tolerancePx: 2, maxCorrections: 8 }

export function jumpLandStart() {
  return { frame: 0, lastTop: null, still: 0, corrections: 0, awaitTop: null, awaitOffset: null, awaitStill: 0 }
}

export function jumpLandStep(state, sample, limits = JUMP_LAND_LIMITS) {
  const next = { ...state, frame: state.frame + 1 }
  if (!sample || sample.gone || !Number.isFinite(sample.top) || !Number.isFinite(sample.offset)) return { action: 'done', state: next }
  next.still = sample.top === state.lastTop ? state.still + 1 : 0
  next.lastTop = sample.top
  if (next.frame >= limits.maxFrames) return { action: 'done', state: next }
  const off = Math.abs(sample.offset) > limits.tolerancePx
  if (!off) return { action: next.still >= limits.stableFrames - 1 ? 'done' : 'wait', state: next }
  if (next.awaitTop !== null) {
    if (sample.top !== next.awaitTop || Math.abs(sample.offset - next.awaitOffset) > limits.tolerancePx) {
      next.awaitTop = null
      next.awaitOffset = null
      next.awaitStill = 0
    } else if (++next.awaitStill >= limits.stableFrames - 1) {
      return { action: 'done', state: next }
    }
  }
  if (next.corrections >= limits.maxCorrections) return { action: 'done', state: next }
  if (next.frame < limits.minFrames || next.still < limits.stableFrames - 1) return { action: 'wait', state: next }
  next.corrections++
  next.awaitTop = sample.top
  next.awaitOffset = sample.offset
  next.awaitStill = 0
  next.still = 0
  return { action: 'correct', state: next }
}

const USER_SCROLL_EVENTS = ['wheel', 'touchmove', 'pointerdown']

export function createJumpLand({ raf, cancelRaf } = {}) {
  const request = raf ?? (fn => requestAnimationFrame(fn))
  const cancel = cancelRaf ?? (id => cancelAnimationFrame(id))
  let active = null
  const stop = () => {
    if (!active) return
    const { box, onUserScroll, frameId } = active
    active = null
    if (frameId !== null) cancel(frameId)
    for (const type of USER_SCROLL_EVENTS) box?.removeEventListener?.(type, onUserScroll)
  }
  const start = (box, el, { onActive } = {}) => {
    stop()
    if (!box || !el) return false
    const run = { box, el, onActive, state: jumpLandStart(), frameId: null, onUserScroll: () => { if (active === run) stop() } }
    active = run
    for (const type of USER_SCROLL_EVENTS) box.addEventListener?.(type, run.onUserScroll, { passive: true })
    const tick = () => {
      if (active !== run) return
      run.frameId = null
      run.onActive?.()
      const gone = el.isConnected === false || box.isConnected === false
      const boxRect = gone ? null : box.getBoundingClientRect()
      const elRect = gone ? null : el.getBoundingClientRect()
      const sample = gone || !boxRect || !elRect
        ? { gone: true }
        : { top: box.scrollTop, offset: elRect.top + elRect.height / 2 - (boxRect.top + boxRect.height / 2) }
      const step = jumpLandStep(run.state, sample)
      run.state = step.state
      if (step.action === 'done') { stop(); return }
      if (step.action === 'correct') el.scrollIntoView({ block: 'center', behavior: 'auto' })
      if (active === run) run.frameId = request(tick)
    }
    run.frameId = request(tick)
    return true
  }
  return { start, stop, get active() { return active !== null } }
}
