import { computed, ref, reactive, watch } from './boot.mjs'
import { ui } from './core-roster.mjs'
import { applyChatTabClose, activateTab } from './chat-open.mjs'
import { closeChatTab, openChatTab } from '../../lib/roster/ctabs.mjs'
import { exploreApi, linkApi } from '../../lib/core/tauri.mjs'
import { afterExplore } from '../../lib/explore/explore-beside.mjs'
import { EXPLORE_TAB, exploreOn, explorePreview } from '../../lib/explore/explore-flag.mjs'
import { createExploreCounter } from '../../lib/explore/explore-count.mjs'
import { createExplore, createExploreImages, EXPLORE_LOOK_MS, exploreState } from '../../lib/explore/explore-store.mjs'
import { EXPLORE_ALL, exploreCats } from '../../lib/explore/explore-view.mjs'
import { t } from '../../lib/i18n/t.mjs'
import { shellKind } from '../../shells/current-shell.mjs'
import { bindNarrowBoxBack } from './narrow-claim-back.mjs'

export function useExplore({ topShown, paneOnly, goTop, backToList, sheetNav }) {
  if (!exploreOn()) return { on: false }
  const st = reactive(exploreState())
  const srcs = reactive({})
  const cat = ref(EXPLORE_ALL)
  const failText = ref('')
  const store = createExplore({ st, api: exploreApi, platform: shellKind, samples: explorePreview() })
  const images = createExploreImages({ load: path => exploreApi.image(path), srcs })
  const goods = reactive({ open: false })
  const showGoods = on => { goods.open = on; failText.value = '' }
  bindNarrowBoxBack('explore-goods', { state: goods, hide: () => showGoods(false) }, sheetNav)
  const isSample = key => [st.data?.ad, ...(st.data?.news ?? []), ...(st.data?.products ?? [])].some(x => x?.key === key && x.sample)
  const counter = createExploreCounter({ send: items => exploreApi.count(items), skip: isSample })
  const beside = computed(() => paneOnly.value === '' && ui.mode === 'merged')
  let before = ''
  const showBeside = () => {
    if (ui.active === EXPLORE_TAB) return
    before = ui.active
    if (ui.tabs.includes(EXPLORE_TAB)) { activateTab(EXPLORE_TAB); return }
    applyChatTabClose(openChatTab(ui, EXPLORE_TAB, ui.pinnedChat))
  }
  const leaveBeside = () => { if (ui.tabs.includes(EXPLORE_TAB)) applyChatTabClose(afterExplore(ui, before)) }
  const pick = key => { cat.value = key; showGoods(false); if (beside.value) showBeside() }
  const open = async url => {
    failText.value = ''
    try { await linkApi.openLink(url) } catch (e) { console.warn('[ASN]', `探索的連結打不開：${String(e?.message ?? e)}`); failText.value = t('explore.open_failed') }
  }
  watch([() => topShown.value === 'explore', beside], ([shown, side], [was] = []) => { if (!shown) { if (was) counter.left(); showGoods(false); if (side) leaveBeside(); return } if (!was) counter.opened(); void store.open(); if (side) showBeside() }, { immediate: true })
  watch([paneOnly, () => ui.tabs.includes(EXPLORE_TAB)], ([only, has]) => {
    if (only === '' || !has) return
    const wasOn = ui.active === EXPLORE_TAB
    applyChatTabClose(closeChatTab(ui, EXPLORE_TAB))
    if (!wasOn) return
    goTop('explore')
    if (paneOnly.value === 'chat') backToList()
  }, { immediate: true })
  setInterval(() => { if (topShown.value === 'explore' && document.visibilityState === 'visible') store.stay() }, EXPLORE_LOOK_MS)
  watch(() => st.data, d => { images.again(); if (!exploreCats(d).some(c => c.key === cat.value)) cat.value = EXPLORE_ALL })
  return { on: true, title: t('explore.title'), st, cat, cats: computed(() => exploreCats(st.data)), failText, beside, goods, goodsTitle: t('explore.goods_all'), showGoods, pick, open, retry: () => store.open({ force: true }), srcOf: images.srcOf, broken: images.broken, seen: counter.shown, hit: counter.clicked }
}
