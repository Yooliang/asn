import { createBell, BELL_DOWN_TEXT } from './web-bell.mjs'
import { createPresence } from './web-presence.mjs'

export const BELL_BANNER_KEY = 'web-bell-down'
export const BELL_BANNER_ACTION = '重新連線'

export function createWebServices({ backend, session, base, anon, version, screen, banner, emit, win = globalThis, bellDeps = {} }) {
  const bell = createBell({
    backend, base, anon, emit, ...bellDeps,
    onDown: () => banner.show({ key: BELL_BANNER_KEY, text: BELL_DOWN_TEXT, level: 'warn', action: BELL_BANNER_ACTION, onAction: () => { banner.withdraw(BELL_BANNER_KEY); bell.reconnect() } }),
    onUp: () => banner.withdraw(BELL_BANNER_KEY),
  })
  const presence = createPresence({ backend, session, version, screen, win })
  const sync = signedIn => {
    if (signedIn) { presence.start(); bell.start() } else { presence.stop(); bell.stop(); banner.withdraw(BELL_BANNER_KEY) }
  }
  screen.onVisibility(() => { if (screen.visible() && session.signedIn()) bell.reconnect() })
  session.onChange(sync)
  sync(session.signedIn())
  return { bell, presence, sync }
}
