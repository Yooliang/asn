import { dropSlot } from './device-order.mjs'

const siblingRows = grip => [...(grip?.closest('.m-dv-row')?.parentElement?.children ?? [])].filter(el => el.matches('.m-dv-row[data-dev]')).map(el => {
  const r = el.getBoundingClientRect()
  return { key: el.dataset.dev, top: r.top, height: r.height }
})

export function createGripDrag({ drag, canStart, reorder }) {
  return {
    down(key, e) {
      if (!canStart(key)) return
      e.currentTarget?.setPointerCapture?.(e.pointerId)
      Object.assign(drag, { key, over: '', after: false })
    },
    move(e) {
      if (!drag.key) return
      const slot = dropSlot(siblingRows(e.currentTarget), e.clientY)
      Object.assign(drag, { over: slot.target, after: slot.after })
    },
    up() {
      if (drag.key && drag.over) reorder(drag.key, drag.over, drag.after)
      Object.assign(drag, { key: '', over: '', after: false })
    },
    cancel() {
      Object.assign(drag, { key: '', over: '', after: false })
    },
  }
}
