export const FG_RENEW_MS = 30_000

export function startForegroundReport(report, { win = globalThis.window, doc = globalThis.document, every = setInterval, log = (...args) => console.info('[ASN]', ...args) } = {}) {
  if (win.__asnFgEvent) return log('前景回報這一頁已經綁過，這次不再掛監聽與續命')
  const visible = () => doc.visibilityState === 'visible'
  let away = false
  const tell = fg => { away = fg !== true; report(fg) }
  win.__asnFgEvent = tell
  doc.addEventListener('visibilitychange', () => tell(visible()))
  tell(visible())
  every(() => { if (visible() && !away) tell(true) }, FG_RENEW_MS)
}
