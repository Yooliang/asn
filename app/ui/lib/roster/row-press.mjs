import { sinceMs } from '../core/paced-query.mjs'

export const ROW_PRESS_MS = 500
export const ROW_PRESS_MOVE_PX = 10
const CLICK_GUARD_MS = 800

export const isMenuKey = e => !e.isComposing && (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))

export function createRowPress({ ms = ROW_PRESS_MS, setTimer = (f, t) => setTimeout(f, t), clearTimer = id => clearTimeout(id), now = () => Date.now(), onLong } = {}) {
  let timer = 0
  let origin = null
  let pressing = false
  let fired = false
  let firedAt = -Infinity
  let upAt = -Infinity
  const cancel = () => { if (timer) clearTimer(timer); timer = 0; origin = null }
  const fire = (id, at) => { firedAt = now(); fired = true; try { onLong?.(id, at) } catch (e) { console.info('[ASN] 長按選單', e?.message ?? e) } }
  return {
    down(id, e) {
      cancel()
      pressing = false
      if (!id || e?.pointerType === 'mouse') return
      pressing = true
      fired = false
      origin = { clientX: e?.clientX ?? 0, clientY: e?.clientY ?? 0 }
      const at = origin
      timer = setTimer(() => { timer = 0; origin = null; fire(id, at) }, ms)
    },
    move(e) {
      if (!timer || !origin) return
      if (Math.hypot((e?.clientX ?? 0) - origin.clientX, (e?.clientY ?? 0) - origin.clientY) > ROW_PRESS_MOVE_PX) cancel()
    },
    up() {
      if (pressing && fired) upAt = now()
      pressing = false
      cancel()
    },
    menu(id, e) {
      const wasPressing = pressing
      cancel()
      if (!id) return
      if (wasPressing && fired && sinceMs(firedAt, now()) < CLICK_GUARD_MS) return
      if (!wasPressing && sinceMs(upAt, now()) < CLICK_GUARD_MS) return
      fire(id, { clientX: e?.clientX ?? 0, clientY: e?.clientY ?? 0 })
    },
    key(id, e) {
      if (!id || !isMenuKey(e)) return
      e.preventDefault()
      const r = e.target.getBoundingClientRect()
      fire(id, { clientX: r.left, clientY: r.bottom })
    },
    lastAt() { return Math.max(firedAt, upAt) },
    swallowClick() { return sinceMs(upAt, now()) < CLICK_GUARD_MS },
  }
}

export function rowPressBind(press, id) {
  return {
    onPointerdown: e => press.down(id, e),
    onPointermove: e => press.move(e),
    onPointerup: () => press.up(),
    onPointercancel: () => press.up(),
    onPointerleave: () => press.up(),
    onDragstart: () => press.up(),
    onKeydown: e => press.key(id, e),
    onContextmenu: e => { e.preventDefault(); press.menu(id, e) },
    onClickCapture: e => { if (press.swallowClick()) { e.stopImmediatePropagation(); e.preventDefault() } },
  }
}
