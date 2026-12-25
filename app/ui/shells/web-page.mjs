import { sessionStore } from '../lib/settings/local-prefs.mjs'

export function browserPage(win = globalThis) {
  return {
    session: sessionStore(),
    search: () => win.location.search,
    origin: () => win.location.origin,
    pathname: () => win.location.pathname,
    assign: url => win.location.assign(url),
    clean: (url = win.location.pathname, state = null) => win.history.replaceState(state, '', url),
    state: () => win.history.state,
    hash: () => win.location.hash,
    reload: () => win.location.reload(),
    cover: () => { win.document.body.inert = true; win.document.body.style.setProperty('display', 'none', 'important') },
  }
}
