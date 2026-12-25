import { focusMenu, hasFocus, leaveMenu, menuKeydown } from '../core/menu-keys.mjs'
import { isMenuKey } from './row-press.mjs'

export function createPageMenuKeys(menus, find) {
  const { watch } = globalThis.Vue
  let from = null
  const elOf = m => (m.open() ? find(m.at) : null)
  const openerOf = m => m.opener?.() ?? from
  const top = () => menus.find(m => elOf(m))
  const later = run => { setTimeout(run, 0) }

  watch(() => menus.map(m => Boolean(m.open())), (now, old) => menus.forEach((m, i) => {
    if (now[i] === old[i]) return
    if (old[i]) leaveMenu(find(m.at), openerOf(m))
    else if (m.opener && hasFocus(m.opener())) later(() => focusMenu(elOf(m)))
  }))
  return e => {
    if (isMenuKey(e) && e.defaultPrevented) {
      from = e.target
      later(() => { const m = top(); if (m) focusMenu(elOf(m)) })
      return
    }
    const m = top()
    if (!m || e.key === 'Escape') return
    if (m.opener && e.key === 'ArrowLeft' && elOf(m).contains(e.target)) { e.preventDefault(); m.shut(); return }
    menuKeydown(e, { menu: elOf(m), opener: openerOf(m), shut: m.shut })
  }
}
