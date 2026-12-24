import { SINGLE_PANE_BELOW } from '../lib/roster/merge.mjs'

export const ATTRS_DESKTOP = Object.freeze({ input: 'pointer', layout: 'split' })
export const ATTRS_ANDROID = Object.freeze({ input: 'touch', layout: 'stack' })
export const ATTRS_WEB = Object.freeze({ input: 'pointer', layout: 'split' })

export function webAttrs(win = globalThis) {
  const coarse = win?.matchMedia?.('(pointer: coarse)')?.matches === true
  const width = Number(win?.innerWidth)
  return Object.freeze({ input: coarse ? 'touch' : 'pointer', layout: Number.isFinite(width) && width < SINGLE_PANE_BELOW ? 'stack' : 'split' })
}

export function stopIosFocusZoom(doc = globalThis.document, css = globalThis.CSS) {
  if (css?.supports?.('-webkit-touch-callout', 'none') !== true) return false
  const meta = doc?.querySelector?.('meta[name="viewport"]')
  if (!meta || /maximum-scale/.test(meta.content)) return false
  meta.content = `${meta.content},maximum-scale=1`
  return true
}

export const INPUT_VALUES = Object.freeze(['pointer', 'touch'])
export const LAYOUT_VALUES = Object.freeze(['split', 'stack'])

/** 把平台屬性寫到根元素（通常是 document.documentElement）；值不合法就不寫，免得畫出規範外的狀態 */
export function applyPlatformAttrs(root, attrs) {
  if (!root || !attrs) return
  if (INPUT_VALUES.includes(attrs.input)) root.setAttribute('data-input', attrs.input)
  if (LAYOUT_VALUES.includes(attrs.layout)) root.setAttribute('data-layout', attrs.layout)
}

export function keepWebAttrs(root, win = globalThis) {
  const apply = () => applyPlatformAttrs(root, webAttrs(win))
  apply()
  win?.addEventListener?.('resize', apply)
  win?.matchMedia?.('(pointer: coarse)')?.addEventListener?.('change', apply)
  return apply
}
