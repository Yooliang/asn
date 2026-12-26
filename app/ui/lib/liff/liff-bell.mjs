import { createBell } from '../web/web-bell.mjs'

export function createLiffBell({ backend, session, base, anon, screen, emit, onJoin = () => {}, log = console.warn, bellDeps = {} }) {
  let joining = false
  const pass = (event, payload) => {
    if (!joining) return emit(event, payload)
    joining = false
    return onJoin()
  }
  const bell = createBell({ backend, base, anon, emit: pass, onUp: () => { joining = true }, log, ...bellDeps, onDown: n => log('[ASN]', `LINE 入口的即時通知連續 ${n} 次連不上，改靠定時更新`) })
  const sync = signedIn => (signedIn ? bell.start() : bell.stop())
  screen.onVisibility(() => { if (screen.visible() && session.signedIn()) bell.reconnect() })
  session.onChange(sync)
  sync(session.signedIn())
  return bell
}
