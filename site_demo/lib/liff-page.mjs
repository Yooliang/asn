export const LIFF_ROUTE_KEY = '__demoLiffRoute'
export const LIFF_DEMO_ENTRY = 'liff-demo.mjs'

export const liffRouteJs = route => `window.${LIFF_ROUTE_KEY} = ${JSON.stringify(String(route ?? '/'))};`

const split = path => {
  const h = path.indexOf('#')
  const rest = h < 0 ? path : path.slice(0, h)
  const q = rest.indexOf('?')
  return { pathname: q < 0 ? rest : rest.slice(0, q), search: q < 0 ? '' : rest.slice(q), hash: h < 0 ? '' : path.slice(h) }
}

export const memoryPage = start => {
  const entries = [{ path: String(start || '/'), state: null }]
  let at = 0
  const now = () => split(entries[at].path)
  return {
    entries,
    location: { get pathname() { return now().pathname }, get search() { return now().search }, get hash() { return now().hash } },
    history: {
      get state() { return entries[at].state },
      pushState: (state, _title, path) => { entries.splice(at + 1, Infinity, { path: String(path), state }); at += 1 },
      replaceState: (state, _title, path) => { entries[at] = { path: String(path), state } },
    },
    addEventListener() {},
  }
}
