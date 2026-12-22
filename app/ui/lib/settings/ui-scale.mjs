export const UI_SCALES = Object.freeze([100, 110, 125, 150])
export const UI_SCALE_DEFAULT = 100
export const UI_SCALE_LABEL = Object.freeze({ 100: '100%', 110: '110%', 125: '125%', 150: '150%' })

export const normalizeUiScale = v => (UI_SCALES.includes(v) ? v : UI_SCALE_DEFAULT)

export function scaleKeyDelta(e) {
  if (!e || !(e.ctrlKey || e.metaKey) || e.altKey) return null
  if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') return 1
  if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') return -1
  if (e.key === '0' || e.code === 'Numpad0') return 0
  return null
}
