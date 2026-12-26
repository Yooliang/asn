import { sessionStore } from '../lib/settings/local-prefs.mjs'

export function browserPage(win = globalThis) {
  return {
    session: sessionStore(),
    search: () => win.location.search,
    origin: () => win.location.origin,
    pathname: () => win.location.pathname,
    assign: url => win.location.assign(url),
    reload: () => win.location.reload(),
    onStorage: fn => win.addEventListener('storage', fn),
    onOnline: fn => win.addEventListener('online', fn),
    clean: (url = win.location.pathname, state = null) => win.history.replaceState(state, '', url),
    state: () => win.history.state,
    hash: () => win.location.hash,
    reload: () => win.location.reload(),
    cover: () => { win.document.body.inert = true; win.document.body.style.display = 'none' },
  }
}
