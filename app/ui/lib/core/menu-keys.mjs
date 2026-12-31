const MOVES = Object.freeze({
  ArrowDown: (at, n) => (at + 1) % n,
  ArrowUp: (at, n) => (at < 0 ? n - 1 : (at - 1 + n) % n),
  Home: () => 0,
  End: (at, n) => n - 1,
})
const ITEM = 'button[role^="menuitem"]:not([disabled]), [role="button"][tabindex="0"]'

const isTab = e => e.key === 'Tab' || e.code === 'Tab'
const itemsIn = menu => [...(menu?.querySelectorAll(ITEM) ?? [])]
export const hasFocus = el => Boolean(el?.contains(el.getRootNode().activeElement))

export const openedByKey = e => e?.type === 'click' && e.detail === 0

export function focusMenu(menu) {
  const all = itemsIn(menu)
  ;(all.find(el => el.getAttribute('aria-disabled') !== 'true') ?? all[0])?.focus({ preventScroll: true })
}

export function leaveMenu(menu, opener) {
  if (hasFocus(menu)) opener?.focus({ preventScroll: true })
}

function fromOpener(e, menu, shut) {
  if (e.key !== 'ArrowDown' && (!isTab(e) || e.shiftKey)) return
  if (!itemsIn(menu).length) { if (isTab(e)) shut(); return }
  e.preventDefault()
  focusMenu(menu)
}

export function menuKeydown(e, { menu, opener, shut }) {
  if (e.key === 'Escape') { leaveMenu(menu, opener); shut(); return }
  if (e.isComposing || !menu) return
  if (opener?.contains(e.target)) { fromOpener(e, menu, shut); return }
  if (!menu.contains(e.target)) return
  if (isTab(e)) { leaveMenu(menu, opener); shut(); return }
  const all = itemsIn(menu)
  if (!Object.hasOwn(MOVES, e.key) || !all.length) return
  e.preventDefault()
  all[MOVES[e.key](all.indexOf(e.target.closest(ITEM)), all.length)].focus({ preventScroll: true })
}
