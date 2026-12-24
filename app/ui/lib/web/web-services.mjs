import { notify, withdraw } from '../notice/notify.mjs'
import { createBell } from './web-bell.mjs'
import { createWebLink } from './web-link.mjs'
import { createPresence } from './web-presence.mjs'

const defaultNotice = { show: ctx => notify('web_bell_down', {}, ctx), hide: () => withdraw('web_bell_down') }

export function createWebServices({ backend, session, base, anon, version, screen, emit, win = globalThis, bellDeps = {}, linkDeps = {}, notice = defaultNotice }) {
  const link = createWebLink({ backend, base, emit, screen, version, ...linkDeps })
  const bell = createBell({
    backend, base, anon, emit, ...bellDeps,
    onWho: who => link.configure(who),
    onDown: () => notice.show({ onAction: () => { notice.hide(); bell.reconnect() } }),
    onUp: () => notice.hide(),
  })
  const presence = createPresence({ backend, session, version, screen, win })
  const sync = signedIn => {
    if (signedIn) { presence.start(); bell.start() } else { presence.stop(); bell.stop(); link.stop(); notice.hide() }
  }
  screen.onVisibility(() => { if (screen.visible() && session.signedIn()) bell.reconnect() })
  session.onChange(sync)
  sync(session.signedIn())
  return { bell, link, presence, sync }
}
