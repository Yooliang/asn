import { dropSlot } from '../device/device-order.mjs'

export const SORT_START_PX = 5
export const SORT_CROSS_PX = 48

const idle = { key: '', over: '', after: false }

export function sortMarks(drag, key, prefix = '') {
  const held = Boolean(key) && drag.key === key
  const over = Boolean(key) && drag.over === key
  return { [`${prefix}dragging`]: held, [`${prefix}drop-before`]: over && !drag.after, [`${prefix}drop-after`]: over && drag.after }
}

export function sortRows(container, selector, keyAttr, axis) {
  return [...(container?.querySelectorAll(selector) ?? [])].map(el => {
    const r = el.getBoundingClientRect()
    return axis === 'x' ? { key: el.dataset[keyAttr], top: r.left, height: r.width } : { key: el.dataset[keyAttr], top: r.top, height: r.height }
  })
}

const outsideCross = (box, e, axis) => {
  if (!box) return false
  if (axis === 'x') return e.clientY < box.top - SORT_CROSS_PX || e.clientY > box.bottom + SORT_CROSS_PX
  return e.clientX < box.left - SORT_CROSS_PX || e.clientX > box.right + SORT_CROSS_PX
}

export function createPointerSort({ drag, canStart, canDrop = () => true, commit, onStart, selector, keyAttr, axis = 'y', threshold = SORT_START_PX, containerOf = el => el.parentElement, pointerTypes = ['mouse', 'pen', 'touch'] }) {
  let armed = null
  let swallow = false

  function onKey(e) {
    if (e.key === 'Escape') abort()
  }

  function onEnd(e) {
    if (armed && e.pointerId === armed.id) release()
  }

  function onLost(e) {
    if (armed && !armed.dead && e.pointerId === armed.id) cancel()
  }

  function abort() {
    if (!armed) return
    try { armed.el.releasePointerCapture?.(armed.id) } catch (e) { console.info('[ASN] 排序放開指標', e?.message ?? e) }
    armed.root?.removeEventListener('keydown', onKey, true)
    armed.dead = true
    Object.assign(drag, idle)
  }

  function release() {
    if (armed) {
      armed.root?.removeEventListener('keydown', onKey, true)
      armed.root?.removeEventListener('pointerup', onEnd)
      armed.root?.removeEventListener('pointercancel', onEnd)
      armed.el.removeEventListener?.('lostpointercapture', onLost)
    }
    armed = null
    Object.assign(drag, idle)
  }

  function cancel() {
    if (!armed) return
    try { armed.el.releasePointerCapture?.(armed.id) } catch (e) { console.info('[ASN] 排序放開指標', e?.message ?? e) }
    release()
  }

  function begin() {
    armed.started = true
    onStart?.()
    Object.assign(drag, { key: armed.key, over: '', after: false })
    armed.el.setPointerCapture?.(armed.id)
    armed.el.addEventListener?.('lostpointercapture', onLost)
    armed.root?.addEventListener('keydown', onKey, true)
  }

  return {
    down(key, e) {
      swallow = false
      if (e.button > 0 || !pointerTypes.includes(e.pointerType ?? 'mouse') || !canStart(key)) return
      if (armed) cancel()
      armed = { key, id: e.pointerId, x: e.clientX, y: e.clientY, el: e.currentTarget, root: e.currentTarget?.ownerDocument, started: false }
      armed.root?.addEventListener('pointerup', onEnd)
      armed.root?.addEventListener('pointercancel', onEnd)
      if (threshold <= 0) begin()
    },
    move(e) {
      if (!armed || armed.dead || e.pointerId !== armed.id) return
      if (!armed.started) {
        if (Math.hypot(e.clientX - armed.x, e.clientY - armed.y) < threshold) return
        begin()
      }
      const container = containerOf(armed.el)
      const slot = outsideCross(container?.getBoundingClientRect(), e, axis)
        ? { target: '', after: false }
        : dropSlot(sortRows(container, selector, keyAttr, axis), axis === 'x' ? e.clientX : e.clientY)
      const { target: over, after } = slot
      const ok = over && over !== drag.key && canDrop(drag.key, over)
      Object.assign(drag, ok ? { over, after } : { over: '', after: false })
    },
    up(e) {
      if (!armed || e?.pointerId !== armed.id) return
      const moved = armed.started
      if (moved && !armed.dead && drag.over) commit(drag.key, drag.over, drag.after)
      swallow = moved
      release()
      if (moved) globalThis.setTimeout(() => { swallow = false }, 0)
    },
    cancel,
    swallowClick(e) {
      if (!swallow) return
      swallow = false
      e.stopImmediatePropagation()
      e.preventDefault()
    },
  }
}
