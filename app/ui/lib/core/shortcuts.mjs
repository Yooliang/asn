export const SHORTCUTS = Object.freeze([
  { key: '1', op: 'rowLine', value: 'words' },
  { key: '2', op: 'rowLine', value: 'quota' },
  { key: '3', op: 'rowLine', value: 'account' },
  { key: '4', op: 'rowLine', value: 'place' },
].map(Object.freeze))

const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .xterm'
const LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-modal="true"]'
const inside = (el, at) => typeof el?.closest === 'function' && !!el.closest(at)
const typingAt = el => inside(el, TYPING) || inside(el, LAYER)
const layerOpen = doc => [...(doc.querySelectorAll(LAYER))].some(el => el.getClientRects().length > 0)

export function shortcutOf(e, doc) {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return null
  const hit = SHORTCUTS.find(s => s.key === e.key)
  return hit && !typingAt(e.target) && !typingAt(doc.activeElement) && !layerOpen(doc) ? hit : null
}

export function listenShortcuts(page, run) {
  const onKey = e => {
    const hit = shortcutOf(e, page)
    if (!hit) return
    e.preventDefault()
    run(hit.op, hit.value)
  }
  page.addEventListener('keydown', onKey)
  return () => page.removeEventListener('keydown', onKey)
}
