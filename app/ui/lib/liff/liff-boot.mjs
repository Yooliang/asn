import { startLiff } from './liff-entry.mjs'
import { createLiffApp, LiffApp } from './liff-app.mjs'
import { liffRoute } from './liff-route.mjs'
import { wakeOnForeground } from '../core/paced-query.mjs'

export function mountLiff({ Vue, login, hostCall, page, parts = {}, screen = null, photoApi = null, el = '#app', log = console.warn }) {
  const nav = (path, { replace = false } = {}) => page.history[replace ? 'replaceState' : 'pushState'](null, '', path)
  const app = createLiffApp({ hostCall, nav, login, reactive: Vue.reactive, log, photoApi, ...(screen ? { screen } : {}) })
  let mounted = false
  const mount = () => {
    if (mounted) return
    mounted = true
    const vm = Vue.createApp(LiffApp, { app })
    for (const [tag, part] of Object.entries(parts)) vm.component(tag, part)
    vm.mount(el)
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
  if (screen) wakeOnForeground(screen, [app.poll, app.listBack])
  return { app, done: entry.done.then(() => landed).then(() => mounted) }
}
