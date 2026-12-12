import { onShellEvent } from './shell-events.mjs'

export const FG_RENEW_MS = 30_000
const started = new WeakSet()

export function startForegroundReport(report, { win = globalThis.window, doc = globalThis.document, every = setInterval, log = (...args) => console.info('[ASN]', ...args) } = {}) {
  if (started.has(win)) return log('前景回報這一頁已經綁過，這次不再掛監聽與續命')
  started.add(win)
  const visible = () => doc.visibilityState === 'visible'
  let away = false
  const tell = fg => { away = fg !== true; report(fg) }
  if (!onShellEvent(win, 'shell:fg', tell)) log('前景回報：外殼事件沒有接上事件中心，只靠畫面看不看得到判斷')
  doc.addEventListener('visibilitychange', () => tell(visible()))
  tell(visible())
  every(() => { if (visible() && !away) tell(true) }, FG_RENEW_MS)
}
