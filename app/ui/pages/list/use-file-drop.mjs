import { createPaneDrop } from '../../lib/chat/file-drop.mjs'

export function useFileDrop({ target, view, ui, paneOnly, tabs, paneOf, fail }) {
  const shown = () => (view.value === 'chat' && paneOnly.value !== 'list' ? tabs().find(t => t.id === ui.active) ?? null : null)
  return createPaneDrop({ target, shown, paneOf, fail })
}
