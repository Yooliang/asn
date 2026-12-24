import { notify, withdraw } from '../notice/notify.mjs'
import { createBell } from './web-bell.mjs'
import { createPresence } from './web-presence.mjs'

const defaultNotice = { show: ctx => notify('web_bell_down', {}, ctx), hide: () => withdraw('web_bell_down') }

export function createWebServices({ backend, session, base, anon, version, screen, emit, win = globalThis, bellDeps = {}, notice = defaultNotice }) {
  const bell = createBell({
    backend, base, anon, emit, ...bellDeps,
    onDown: () => notice.show({ onAction: () => { notice.hide(); bell.reconnect() } }),
    onUp: () => notice.hide(),
  })
  const presence = createPresence({ backend, session, version, screen, win })
  const sync = signedIn => {
    if (signedIn) { presence.start(); bell.start() } else { presence.stop(); bell.stop(); notice.hide() }
  }
  screen.onVisibility(() => { if (screen.visible() && session.signedIn()) bell.reconnect() })
  win.addEventListener('online', () => { if (session.signedIn()) bell.online() })
  session.onChange(sync)
  sync(session.signedIn())
  return { bell, presence, sync }
}
