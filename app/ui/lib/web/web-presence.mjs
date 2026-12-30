import { sinceMs } from '../core/paced-query.mjs'

export const PRESENCE_MS = 60_000
export const PRESENCE_HIDDEN_MS = 240_000
export const PRESENCE_LIVE_S = 600
export const COVER_SPARE_MS = 60_000
export const STAY_AGAIN_MS = 3000
export const WEB_WINDOW_NAME = '網頁'
export const WEB_MAIL_AGENT = 'web'

export function createPresence({ backend, session, version, screen, win = globalThis, setTimer = setInterval, clearTimer = clearInterval, now = Date.now, log = console.warn, tabs = null, later = setTimeout, slow = () => false, covering = () => false }) {
  let timer = null
  let sentAt = -Infinity
  let liveMs = 0
  const body = status => ({ window_name: WEB_WINDOW_NAME, version, status, foreground: screen.visible() })
  const gapNow = () => (slow() && liveMs > 0 ? liveMs + (covering() ? COVER_SPARE_MS : 0) : screen.visible() ? PRESENCE_MS : PRESENCE_HIDDEN_MS)
  const liveOf = got => (Number.isInteger(got?.live_seconds) && got.live_seconds > 0 ? Math.min(got.live_seconds, PRESENCE_LIVE_S) * 1000 : 0)
  const failed = why => {
    liveMs = 0
    log('[ASN]', `網頁在線回報失敗：${String(why)}`)
  }
  const beat = async force => {
    if (!session.signedIn()) return
    if (!force && sinceMs(sentAt, now()) < gapNow() - 5000) return
    sentAt = now()
    const wantLive = slow()
    try {
      if (!wantLive) {
        liveMs = 0
        await backend.ping('asn_presence', { body: body('online') })
        return
      }
      const got = await backend.call('asn_presence', { body: { ...body('online'), next_within: PRESENCE_LIVE_S } })
      liveMs = liveOf(got)
    } catch (e) {
      failed(e?.message ?? e)
    }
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
    liveBody: () => (timer !== null && session.signedIn() && slow() ? { ...body('online'), next_within: PRESENCE_LIVE_S } : null),
    covered(got) {
      if (got?.ok !== true) {
        failed(got?.error ?? 'bad_reply')
        return
      }
      sentAt = now()
      liveMs = liveOf(got)
    },
  }
}
