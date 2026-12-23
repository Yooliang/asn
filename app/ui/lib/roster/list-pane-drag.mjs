// 合併模式列表寬度拖動（#6316）：列表與對話之間一條細拖動條，拖動即時變寬（260～480、
// 對話不窄於 360）、雙擊還原 300、鍵盤左右鍵微調；寬度存本機偏好（每台各自一份，不同步）。
// 只在寬版合併模式出現（CSS 控制顯示）；窄版與只看一邊時拖動條隱藏、不作用。
import { LIST_PANE_W, LIST_PANE_MIN_W, LIST_PANE_MAX_W, clampListPaneW, normalizeListPaneW } from './merge.mjs'
import { getLocal, setLocal } from '../settings/local-prefs.mjs'

export const LIST_PANE_W_KEY = 'asnListPaneW'

export function installListPaneDrag(doc = document, store) {
  const shell = doc.querySelector('.shell')
  const pane = shell?.querySelector(':scope > .list-pane')
  if (!shell || !pane || shell.querySelector(':scope > .list-pane-drag')) return null
  let w = normalizeListPaneW(getLocal(LIST_PANE_W_KEY, store))
  const apply = (next, save) => {
    w = clampListPaneW(next, shell.clientWidth)
    shell.style.setProperty('--list-pane-w', `${w}px`)
    handle.setAttribute('aria-valuenow', String(w))
    if (save) setLocal(LIST_PANE_W_KEY, w, store)
    return w
  }
  const handle = doc.createElement('div')
  handle.className = 'list-pane-drag'
  handle.setAttribute('role', 'separator')
  handle.setAttribute('aria-orientation', 'vertical')
  handle.setAttribute('aria-label', '調整列表寬度')
  handle.setAttribute('aria-valuemin', String(LIST_PANE_MIN_W))
  handle.setAttribute('aria-valuemax', String(LIST_PANE_MAX_W))
  handle.tabIndex = 0
  pane.after(handle)
  apply(w, false)
  handle.addEventListener('pointerdown', e => {
    if (e.button !== undefined && e.button !== 0) return
    const startX = e.clientX, startW = w
    handle.setPointerCapture?.(e.pointerId)
    const move = ev => apply(startW + ev.clientX - startX, false)
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      apply(w, true)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
    e.preventDefault()
  })
  handle.addEventListener('dblclick', () => apply(LIST_PANE_W, true))
  handle.addEventListener('keydown', e => {
    const step = e.shiftKey ? 20 : 5
    if (e.key === 'ArrowLeft') { apply(w - step, true); e.preventDefault() }
    else if (e.key === 'ArrowRight') { apply(w + step, true); e.preventDefault() }
    else if (e.key === 'Home') { apply(LIST_PANE_W, true); e.preventDefault() }
  })
  return handle
}
