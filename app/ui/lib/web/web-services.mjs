import { notify, withdraw } from '../notice/notify.mjs'
import { BELL_MAX_FAILURES, createBell } from './web-bell.mjs'
import { createWebLink } from './web-link.mjs'
import { createPresence } from './web-presence.mjs'

const defaultNotice = { show: (ctx, late) => (late ? notify('web_link_down', {}, ctx) : notify('web_bell_down', {}, ctx)), hide: () => { withdraw('web_bell_down'); withdraw('web_link_down') } }

export function createWebServices({ backend, session, base, anon, version, screen, emit, win = globalThis, bellDeps = {}, linkDeps = {}, notice = defaultNotice }) {
  let linked = 'off'
  const reconnect = () => { bell.reconnect(); link.retry(); notice.hide() }
  const tell = () => {
    notice.hide()
    if (linked === 'up' || bell.joined()) return
    const late = linked === 'down'
    if (late || bell.failures() >= BELL_MAX_FAILURES) notice.show({ onAction: reconnect }, late)
  }
  const link = createWebLink({ backend, base, emit, screen, ...linkDeps, onState: state => { linked = state; tell() } })
  const bell = createBell({
    backend, base, anon, emit, ...bellDeps,
    onWho: who => link.configure(who),
    onDown: tell,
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
