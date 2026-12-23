import { LIST_PANE_W, LIST_PANE_MIN_W, clampListPaneW, listPaneMaxW, normalizeListPaneW } from './merge.mjs'
import { getLocal, setLocal } from '../settings/local-prefs.mjs'

export const LIST_PANE_W_KEY = 'asnListPaneW'

export function createListPaneDrag({ phone = false, store, state = {} } = {}) {
  state.w = normalizeListPaneW(getLocal(LIST_PANE_W_KEY, store))
  state.shellW = 0
  let drag = null
  const displayW = () => clampListPaneW(state.w, state.shellW)
  const maxW = () => listPaneMaxW(state.shellW)
  const save = () => setLocal(LIST_PANE_W_KEY, state.w, store)
  const apply = (next, persist) => {
    state.w = clampListPaneW(next, state.shellW)
    if (persist) save()
    return state.w
  }
  const detach = () => {
    if (!drag) return
    drag.root?.removeEventListener('keydown', onKey, true)
    drag.el?.removeEventListener?.('lostpointercapture', onLost)
    drag = null
  }
  const cancel = () => {
    if (!drag) return
    const { startW, el, id } = drag
    try { el.releasePointerCapture?.(id) } catch (e) { console.info('[ASN] 列表寬度放開指標', e?.message ?? e) }
    detach()
    state.w = startW
  }
  function onKey(e) {
    if (e.key === 'Escape') cancel()
  }
  function onLost(e) {
    if (drag && e.pointerId === drag.id) cancel()
  }
  return {
    phone,
    state,
    minW: LIST_PANE_MIN_W,
    displayW,
    maxW,
    style: () => (phone ? {} : { '--list-pane-w': `${displayW()}px` }),
    resize(shellW) { if (Number.isFinite(shellW) && shellW > 0) state.shellW = shellW },
    down(e) {
      if (phone || (e.button !== undefined && e.button !== 0)) return
      if (drag) cancel()
      drag = { id: e.pointerId, startX: e.clientX, startW: displayW(), el: e.currentTarget, root: e.currentTarget?.ownerDocument }
      state.w = drag.startW
      drag.el?.setPointerCapture?.(drag.id)
      drag.el?.addEventListener?.('lostpointercapture', onLost)
      drag.root?.addEventListener('keydown', onKey, true)
      e.preventDefault?.()
    },
    move(e) {
      if (!drag || e.pointerId !== drag.id) return
      apply(drag.startW + e.clientX - drag.startX, false)
    },
    up(e) {
      if (!drag || e.pointerId !== drag.id) return
      detach()
      apply(state.w, true)
    },
    cancel(e) {
      if (drag && (e === undefined || e.pointerId === drag.id)) cancel()
    },
    lost: onLost,
    dblclick() { if (!phone) apply(LIST_PANE_W, true) },
    key(e) {
      if (phone) return
      const step = e.shiftKey ? 20 : 5
      if (e.key === 'ArrowLeft') { apply(displayW() - step, true); e.preventDefault?.() }
      else if (e.key === 'ArrowRight') { apply(displayW() + step, true); e.preventDefault?.() }
      else if (e.key === 'Home') { apply(LIST_PANE_W, true); e.preventDefault?.() }
    },
  }
}
