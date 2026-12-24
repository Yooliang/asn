import { startLiff } from './liff-entry.mjs'
import { createLiffApp, LiffApp } from './liff-app.mjs'
import { liffRoute } from './liff-route.mjs'

export function mountLiff({ Vue, login, hostCall, page, el = '#app', log = console.warn }) {
  const nav = (path, { replace = false } = {}) => page.history[replace ? 'replaceState' : 'pushState'](null, '', path)
  const app = createLiffApp({ hostCall, nav, login, reactive: Vue.reactive, log })
  let mounted = false
  const mount = () => {
    if (mounted) return
    mounted = true
    Vue.createApp(LiffApp, { app }).mount(el)
  }
  let landed = Promise.resolve()
  const entry = startLiff({
    login,
    log,
    view: {
      show: ({ phase, text }) => {
        if (phase === 'unusable') {
          app.showUnusable(text)
          mount()
        } else if (phase === 'ready') {
          landed = app.open(liffRoute(page.location.pathname)).then(mount)
        } else if (phase === 'consent') {
          landed = app.openConsent(liffRoute(page.location.pathname)).then(mount)
        }
      },
    },
  })
  page.addEventListener('popstate', () => { void app.open(liffRoute(page.location.pathname)) })
  return { app, done: entry.done.then(() => landed).then(() => mounted) }
}
