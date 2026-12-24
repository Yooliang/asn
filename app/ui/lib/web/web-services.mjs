import { notify, withdraw } from '../notice/notify.mjs'
import { BELL_MAX_FAILURES, createBell } from './web-bell.mjs'
import { createWebLink } from './web-link.mjs'
import { createPresence } from './web-presence.mjs'

const defaultNotice = { show: (ctx, key) => notify(key, {}, ctx), hide: () => { withdraw('web_bell_down'); withdraw('web_link_down') } }

export function createWebServices({ backend, session, base, anon, version, screen, emit, win = globalThis, bellDeps = {}, linkDeps = {}, notice = defaultNotice }) {
  let linked = 'off'
  const reconnect = () => { bell.reconnect(); link.retry(); notice.hide() }
  const tell = () => {
    const key = linked === 'up' || bell.joined() ? '' : linked === 'down' ? 'web_link_down' : bell.failures() >= BELL_MAX_FAILURES ? 'web_bell_down' : ''
    notice.hide()
    if (key) notice.show({ onAction: reconnect }, key)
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
