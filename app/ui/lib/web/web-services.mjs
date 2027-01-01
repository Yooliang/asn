import { notify, withdraw } from '../notice/notify.mjs'
import { BELL_EVENT, BELL_MAX_FAILURES, createBell } from './web-bell.mjs'
import { createWebLink } from './web-link.mjs'
import { createPresence } from './web-presence.mjs'

const NOTICES = Object.freeze({
  web_bell_down: ctx => notify('web_bell_down', {}, ctx),
  web_link_down: ctx => notify('web_link_down', {}, ctx),
  link_replaced: ctx => notify('link_replaced', {}, ctx),
})
const defaultNotice = { show: (ctx, key) => NOTICES[key](ctx), hide: () => { for (const key of Object.keys(NOTICES)) withdraw(key) } }

export function createWebServices({ backend, session, base, anon, version, screen, emit, win = globalThis, bellDeps = {}, linkDeps = {}, notice = defaultNotice, tabs = null }) {
  let linked = 'off'
  let shown = ''
  const hide = () => { shown = ''; notice.hide() }
  const reconnect = () => { bell.reconnect(); link.retry(); hide() }
  const wanted = () => {
    if (linked === 'up') return ''
    const lost = bell.failures() >= BELL_MAX_FAILURES
    if (linked === 'replaced' && !lost) return 'link_replaced'
    if (bell.joined()) return ''
    if (linked === 'down') return 'web_link_down'
    return lost ? 'web_bell_down' : ''
  }
  const tell = () => {
    const key = wanted()
    if (key === 'link_replaced' && shown === key) return
    hide()
    shown = key
    if (key) notice.show({ onAction: reconnect }, key)
  }
  const link = createWebLink({ backend, base, emit, screen, version, ...linkDeps, bellUp: () => bell.joined(), livePresence: () => presence.liveBody(), coverPresence: got => presence.covered(got), onState: state => { linked = state; tell() } })
  const bell = createBell({
    backend, base, anon, emit, ...bellDeps,
    onWho: who => link.configure(who),
    onDown: tell,
    onLost: () => link.bellLost(),
    onUp: () => { hide(); if (linked === 'replaced') tell() },
  })
  const presence = createPresence({ backend, session, version, screen, win, tabs, slow: () => link.slow(), covering: () => link.covering() })
  tabs?.onMail(() => { if (session.signedIn()) emit(BELL_EVENT, { kind: 'mail' }) })
  const sync = signedIn => {
    if (signedIn) { presence.start(); bell.start() } else { presence.stop(); bell.stop(); link.stop(); hide() }
  }
  screen.onVisibility(() => { if (screen.visible() && session.signedIn()) bell.reconnect() })
  win.addEventListener('online', () => { if (session.signedIn()) { bell.online(); link.wake() } })
  session.onChange(sync)
  sync(session.signedIn())
  return { bell, link, presence, sync }
}
