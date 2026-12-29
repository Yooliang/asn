import { blockContextMenu } from '../../lib/core/nomenu.mjs'
import { createWindowHub, ctl, emit, holdPageOnReloadKeys, quotaWidgetApi, shellApi } from '../../lib/core/tauri.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'
import { t } from '../../lib/i18n/t.mjs'
import { currentLang } from '../../lib/i18n/lang.mjs'
import { WIDGET_TICK_MS, agoText, barWidth, createDragOrClick, noteOf, vendorRows } from '../../lib/account/quota-widget.mjs'
import { vendorIconSvg, withUniqueIds } from '../../lib/roster/vendor-icons.mjs'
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
    const s = reactive({ signedIn: true, failed: false, view: null, pinned: false, folded: false, busy: true, whole: false, tip: '', up: false, now: Date.now() })
    const root = ref(null)
    const load = async refresh => {
      s.busy = true
      try {
        const r = await quotaWidgetApi.view({ lang: currentLang(), offsetMin: -new Date().getTimezoneOffset(), refresh })
        Object.assign(s, { signedIn: r.signed_in, failed: r.failed, view: r.view })
      } catch (e) {
        s.failed = true
        console.warn('[ASN]', '額度小工具讀不到', String(e?.message ?? e))
      }
      s.now = Date.now()
      s.busy = false
    }
    const tell = (what, p) => p.catch(e => console.warn('[ASN]', `額度小工具${what}失敗`, String(e?.message ?? e)))
    const fit = async () => {
      await nextTick()
      const el = root.value
      if (el) s.up = await tell('調整大小', quotaWidgetApi.fit(el.offsetWidth, el.offsetHeight)) === true
    }
    const pin = async () => { if (await tell('固定', quotaWidgetApi.pin(!s.pinned).then(() => true))) s.pinned = !s.pinned }
    const fold = on => {
      Object.assign(s, { folded: on, tip: '', whole: false })
      void tell('記住收起', quotaWidgetApi.fold(on))
    }
    const openAsn = () => {
      if (!s.signedIn) return void tell('打開主視窗', shellApi.showMain())
      void tell('打開帳號頁', Promise.resolve(emit('asn:cmd', { op: 'open-accounts' })))
    }
    const hub = createWindowHub()
    hub.on('auth-signed-out', () => void load(false))
    hub.on('asn:ui-scale', () => void fit())
    onMounted(async () => {
      const prefs = await tell('讀設定', quotaWidgetApi.prefs())
      if (prefs) Object.assign(s, { pinned: prefs.pinned === true, folded: prefs.folded === true })
      new ResizeObserver(() => void fit()).observe(root.value)
      await load(false)
      setInterval(() => void load(false), WIDGET_TICK_MS)
    })
    const rows = computed(() => (s.whole ? s.view?.all : s.view?.rows) ?? [])
    watch(() => s.view?.more, more => { if (!more) s.whole = false })
    let used = 0
    const icons = new Map()
    const icon = vendor => {
      if (!icons.has(vendor)) icons.set(vendor, withUniqueIds(vendorIconSvg(vendor), `qw${used++}`))
      return icons.get(vendor)
    }
    return {
      s, t, root, rows, ICON, icon, barWidth, load, pin, fold, openAsn,
      close: () => ctl('close'),
      hand: createDragOrClick({ drag: () => void tell('拖動', quotaWidgetApi.drag()), click: openAsn }),
      briefs: computed(() => s.view?.briefs ?? []),
      tipRows: computed(() => (s.tip ? vendorRows(s.view, s.tip) : [])),
      when: computed(() => agoText(s.view?.read_at, s.now)),
      note: computed(() => (s.busy && !s.view ? t('widget.loading') : noteOf(s))),
    }
  },
}).mount('#app')
blockContextMenu(document)
holdPageOnReloadKeys()
