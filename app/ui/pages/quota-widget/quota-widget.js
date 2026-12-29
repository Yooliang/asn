import { blockContextMenu } from '../../lib/core/nomenu.mjs'
import { createWindowHub, ctl, emit, holdPageOnReloadKeys, quotaWidgetApi, shellApi } from '../../lib/core/tauri.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'
import { t } from '../../lib/i18n/t.mjs'
import { currentLang } from '../../lib/i18n/lang.mjs'
import { WIDGET_TICK_MS, barWidth, createDragOrClick, noteOf, oneColor, readAgo, rowsOfVendor, vendorPicture } from '../../lib/account/quota-widget.mjs'
installUiLog({ source: 'quota-widget' })

const { createApp, reactive, computed, ref, watch, nextTick, onMounted } = Vue

const ICON = {
  refresh: 'M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6',
  pin: 'M9 3h6l-1 7 4 4H6l4-4zM12 14v7',
  fold: 'M5 12h14',
  unfold: 'M6 10l6 6 6-6',
  close: 'M6 6l12 12M18 6L6 18',
}

createApp({
  setup() {
    const s = reactive({ signedIn: true, failed: false, view: null, pinned: false, folded: false, busy: true, stuck: false, whole: false, tip: '', up: false, now: Date.now() })
    const root = ref(null)
    const load = async refresh => {
      s.busy = true
      try {
        const r = await quotaWidgetApi.view({ lang: currentLang(), offsetMin: -new Date().getTimezoneOffset(), refresh })
        Object.assign(s, { signedIn: r.signed_in, failed: r.failed, view: r.view })
      } catch (e) {
        s.failed = true
        console.warn('[ASN] quota-widget view', String(e?.message ?? e))
      }
      s.now = Date.now()
      s.busy = false
    }
    const tell = (what, p) => p.catch(e => console.warn(`[ASN] quota-widget ${what}`, String(e?.message ?? e)))
    const act = async (what, p) => {
      const done = await tell(what, p.then(() => true)) === true
      s.stuck = !done
      return done
    }
    const fit = async () => {
      await nextTick()
      const el = root.value
      if (el) s.up = await tell('fit', quotaWidgetApi.fit(el.offsetWidth, el.offsetHeight)) === true
    }
    const pin = async () => { if (await act('pin', quotaWidgetApi.pin(!s.pinned))) s.pinned = !s.pinned }
    const fold = on => {
      Object.assign(s, { folded: on, tip: '', whole: false })
      void act('fold', quotaWidgetApi.fold(on))
    }
    const openAsn = () => {
      if (!s.signedIn) return void act('show-main', shellApi.showMain())
      void act('open-accounts', Promise.resolve(emit('asn:cmd', { op: 'open-accounts' })))
    }
    const hub = createWindowHub()
    hub.on('auth-signed-out', () => void load(false))
    hub.on('asn:ui-scale', () => void fit())
    onMounted(async () => {
      const prefs = await tell('prefs', quotaWidgetApi.prefs())
      if (prefs) Object.assign(s, { pinned: prefs.pinned === true, folded: prefs.folded === true })
      new ResizeObserver(() => void fit()).observe(root.value)
      await load(false)
      setInterval(() => void load(false), WIDGET_TICK_MS)
    })
    const rows = computed(() => (s.whole ? s.view?.all : s.view?.rows) ?? [])
    watch(() => s.view?.more, more => { if (!more) s.whole = false })
    return {
      s, t, root, rows, ICON, icon: vendorPicture, oneColor, barWidth, load, pin, fold, openAsn,
      close: () => ctl('close'),
      hand: createDragOrClick({ drag: () => void tell('drag', quotaWidgetApi.drag()), click: openAsn }),
      briefs: computed(() => s.view?.briefs ?? []),
      tipRows: computed(() => (s.tip ? rowsOfVendor(s.view, s.tip) : [])),
      when: computed(() => readAgo(s.view?.read_at, s.now)),
      note: computed(() => (s.busy && !s.view ? t('widget.loading') : s.stuck ? t('widget.stuck') : noteOf(s))),
    }
  },
}).mount('#app')
blockContextMenu(document)
holdPageOnReloadKeys()
