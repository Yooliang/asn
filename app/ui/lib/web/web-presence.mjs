import { sinceMs } from '../core/paced-query.mjs'

export const PRESENCE_MS = 60_000
export const PRESENCE_HIDDEN_MS = 300_000
export const STAY_AGAIN_MS = 3000
export const WEB_WINDOW_NAME = '網頁'
export const WEB_MAIL_AGENT = 'web'

export function createPresence({ backend, session, version, screen, win = globalThis, setTimer = setInterval, clearTimer = clearInterval, now = Date.now, log = console.warn, tabs = null, later = setTimeout }) {
  let timer = null
  let sentAt = -Infinity
  const body = status => ({ window_name: WEB_WINDOW_NAME, version, status, foreground: screen.visible() })
  const beat = async force => {
    if (!session.signedIn()) return
    const gap = screen.visible() ? PRESENCE_MS : PRESENCE_HIDDEN_MS
    if (!force && sinceMs(sentAt, now()) < gap - 5000) return
    sentAt = now()
    try { await backend.ping('asn_presence', { body: body('online') }) } catch (e) { log('[ASN]', `網頁在線回報失敗：${String(e?.message ?? e)}`) }
  }
  const leave = () => {
    if (!session.signedIn()) return
    backend.ping('asn_presence', { body: body('offline'), keepalive: true }).catch(e => log('[ASN]', `網頁離線回報失敗：${String(e?.message ?? e)}`))
    tabs?.leaving()
  }
  const stay = () => { if (timer !== null) void beat(true) }
  tabs?.onLeave(() => { stay(); later(stay, STAY_AGAIN_MS) })
  const wake = () => { if (screen.visible()) void beat(false) }
  return {
    start() {
      if (timer !== null) return
      void beat(true)
      timer = setTimer(() => void beat(false), PRESENCE_MS)
      win.addEventListener('pagehide', leave)
      screen.onVisibility(wake)
    },
    stop() {
      if (timer === null) return
      clearTimer(timer)
      timer = null
      win.removeEventListener('pagehide', leave)
    },
    beat,
    leave,
  }
}
