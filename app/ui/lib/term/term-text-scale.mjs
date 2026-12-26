const PROBE_PX = 100
const PROBE = 'W'.repeat(10)
const SAME_WITHIN = 0.02

export function textScale({ doc = globalThis.document, Canvas = globalThis.OffscreenCanvas } = {}) {
  if (!doc?.body || typeof Canvas !== 'function') return 1
  const ctx = new Canvas(1, 1).getContext('2d')
  if (!ctx) return 1
  ctx.font = `${PROBE_PX}px monospace`
  const drawn = ctx.measureText(PROBE).width
  const el = doc.createElement('span')
  el.textContent = PROBE
  Object.assign(el.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre', letterSpacing: '0', fontFamily: 'monospace', fontSize: `${PROBE_PX}px` })
  doc.body.append(el)
  const shown = el.offsetWidth
  el.remove()
  const scale = shown / drawn
  return Number.isFinite(scale) && scale > 0 && Math.abs(scale - 1) > SAME_WITHIN ? scale : 1
}

export function openAtTextScale(term, el, scale = textScale()) {
  if (scale === 1) return term.open(el)
  const Canvas = globalThis.OffscreenCanvas
  globalThis.OffscreenCanvas = class extends Canvas {
    getContext(...args) {
      const ctx = super.getContext(...args)
      const measure = ctx.measureText.bind(ctx)
      ctx.measureText = text => {
        const m = measure(text)
        return { width: m.width * scale, fontBoundingBoxAscent: m.fontBoundingBoxAscent * scale, fontBoundingBoxDescent: m.fontBoundingBoxDescent * scale }
      }
      return ctx
    }
  }
  try { return term.open(el) } finally { globalThis.OffscreenCanvas = Canvas }
}
