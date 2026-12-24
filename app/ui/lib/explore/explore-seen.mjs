export const SEEN_RATIO = 0.5

export function createSeen({ onSeen, Observer = globalThis.IntersectionObserver }) {
  if (typeof Observer !== 'function') return { watch() {}, stop() {} }
  const inside = new Set()
  let watched = new Set()
  const io = new Observer(list => {
    for (const e of list) {
      if (!e.isIntersecting || e.intersectionRatio < SEEN_RATIO) { inside.delete(e.target); continue }
      if (inside.has(e.target)) continue
      inside.add(e.target)
      onSeen(e.target.dataset.key)
    }
  }, { threshold: [0, SEEN_RATIO] })
  return {
    watch(els) {
      const next = new Set(els)
      for (const el of watched) if (!next.has(el)) { io.unobserve(el); inside.delete(el) }
      for (const el of next) if (!watched.has(el)) io.observe(el)
      watched = next
    },
    stop() { io.disconnect(); watched = new Set(); inside.clear() },
  }
}
