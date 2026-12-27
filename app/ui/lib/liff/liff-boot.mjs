import { startLiff } from './liff-entry.mjs'
import { createLiffApp, LiffApp } from './liff-app.mjs'
import { createBackLayer } from './liff-layer.mjs'
import { liffPath, liffRoute } from './liff-route.mjs'
import { wakeOnForeground } from '../core/paced-query.mjs'
import { guardImeKeys } from '../core/ime-keys.mjs'
import { keepHandlersOnClockBack } from '../core/clock-back.mjs'
import { setDraftKeeper } from '../chat/draft-store.mjs'

export const LIFF_HISTORY_MARK = 'asnLiff'
export const LIFF_LIST_BELOW = Object.freeze(['room', 'invite'])
const MARK = Object.freeze({ [LIFF_HISTORY_MARK]: true })

export function mountLiff({ Vue, login, hostCall, page, parts = {}, screen = null, photoApi = null, keep = null, el = '#app', log = console.warn }) {
  const nav = (path, { replace = false } = {}) => page.history[replace ? 'replaceState' : 'pushState'](MARK, '', path)
  const listBelow = shown => {
    if (!LIFF_LIST_BELOW.includes(shown) || page.history.state?.[LIFF_HISTORY_MARK]) return
    const { pathname, search = '', hash = '' } = page.location
    nav(liffPath({ kind: 'list' }), { replace: true })
    nav(`${pathname}${search}${hash}`)
  }
  const app = createLiffApp({ hostCall, nav, login, reactive: Vue.reactive, log, photoApi, keep: keep?.unsent, restart: () => { login.holdTrip?.(); page.location.reload() }, ...(screen ? { screen } : {}) })
  if (keep) setDraftKeeper(keep.drafts)
  const layer = createBackLayer({ push: () => nav(page.location.pathname), history: page.history })
  let mounted = false
  const mount = () => {
    if (mounted) return
    mounted = true
    const vm = Vue.createApp(LiffApp, { app, layer })
    for (const [tag, part] of Object.entries(parts)) vm.component(tag, part)
    vm.mount(el)
  }
  let landed = Promise.resolve()
  const entry = startLiff({
    login,
    log,
    view: {
      show: ({ phase, text, retry }) => {
        if (phase === 'unusable') {
          app.showUnusable(text, { retry })
          mount()
        } else if (phase === 'ready' || phase === 'consent') {
          const to = liffRoute(page.location.pathname)
          const opened = phase === 'ready' ? app.open(to) : app.openConsent(to)
          landed = opened.then(shown => listBelow(shown === 'consent' || (shown === 'unusable' && !app.stuck()) ? to?.kind : shown)).then(mount)
        }
      },
    },
  })
  guardImeKeys(page)
  keepHandlersOnClockBack(page)
  page.addEventListener('popstate', () => { if (!layer.popped()) void app.open(liffRoute(page.location.pathname)) })
  if (screen) wakeOnForeground(screen, [app.catchUp, app.poll, app.listQuery])
  return { app, done: entry.done.then(() => landed).then(() => mounted) }
}
