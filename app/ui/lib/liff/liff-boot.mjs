import { startLiff } from './liff-entry.mjs'
import { createLiffApp, LiffApp } from './liff-app.mjs'
import { liffRoute } from './liff-route.mjs'
import { setNarrowPhoneCss } from '../settings/phone-css.mjs'

export function mountLiff({ Vue, login, hostCall, page, parts = {}, el = '#app', log = console.warn }) {
  setNarrowPhoneCss(true, page.document)
  const nav = (path, { replace = false } = {}) => page.history[replace ? 'replaceState' : 'pushState'](null, '', path)
  const app = createLiffApp({ hostCall, nav, reactive: Vue.reactive, log })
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
        }
      },
    },
  })
  page.addEventListener('popstate', () => { void app.open(liffRoute(page.location.pathname)) })
  page.document?.addEventListener('visibilitychange', () => { void app.tick() })
  return { app, done: entry.done.then(() => landed).then(() => mounted) }
}
