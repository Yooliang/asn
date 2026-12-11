export const FG_RENEW_MS = 30_000

export function startForegroundReport(report, { win = globalThis.window, doc = globalThis.document, every = setInterval } = {}) {
  if (win.__asnFgEvent) return
  const visible = () => doc.visibilityState === 'visible'
  let away = false
  const tell = fg => { away = fg !== true; report(fg) }
  win.__asnFgEvent = tell
  doc.addEventListener('visibilitychange', () => tell(visible()))
  tell(visible())
  every(() => { if (visible() && !away) tell(true) }, FG_RENEW_MS)
}
