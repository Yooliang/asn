import { PANE_TELL } from '../../ui/lib/chat/chatpane/pane-bar.mjs'

export const tellProbe = () => {
  const calls = []
  return { calls, provide: [[PANE_TELL, { tell: (key, slots) => calls.push([key, slots?.text ?? '']), untell: () => {} }]] }
}

const paneVm = m => m.container._vnode?.component?.subTree?.component?.proxy ?? null

export const clearBar = m => { const b = paneVm(m)?.bar; if (!b) return; for (const it of b.list()) b.withdraw(it.key) }

export const paneResult = m => {
  const el = paneVm(m) ? m.find('.typing') : null
  const tone = el?.className ?? ''
  const isMessage = /typing-(op|remote)/.test(tone)
  return { kind: /is-failed|typing-(warn|danger)/.test(tone) ? 'fail' : 'ok', text: isMessage ? el.textContent.trim() : '' }
}
