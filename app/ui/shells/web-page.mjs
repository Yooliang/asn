export function browserPage(win = globalThis) {
  return {
    session: win.sessionStorage,
    search: () => win.location.search,
    origin: () => win.location.origin,
    pathname: () => win.location.pathname,
    assign: url => win.location.assign(url),
    clean: () => win.history.replaceState(null, '', win.location.pathname),
  }
}
