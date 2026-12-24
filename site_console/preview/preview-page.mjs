import { AsnExploreCats, AsnExplorePage } from '../../parts/explore-page.mjs'
import { EXPLORE_ALL, exploreCats } from '../explore/explore-view.mjs'
import { readExplore } from '../explore/explore-content.mjs'
import { createExploreImages } from '../explore/explore-store.mjs'
import { exploreImageUrl } from '../web/web-explore.mjs'
import { t } from '../i18n/t.mjs'

const blobText = blob => new Promise((ok, no) => {
  const reader = new FileReader()
  reader.onload = () => ok(reader.result)
  reader.onerror = () => no(reader.error)
  reader.readAsDataURL(blob)
})

export async function loadPreviewImage(path, fetchFn = (...a) => globalThis.fetch(...a)) {
  const res = await fetchFn(exploreImageUrl(path), { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' })
  if (res.status !== 200) throw new Error(`狀態碼 ${res.status}`)
  return blobText(await res.blob())
}

export function previewState({ doc, at, platform }) {
  if (!doc) return { data: null, busy: true, failed: false, why: '' }
  const read = readExplore(JSON.stringify(doc), { now: at, platform, samples: true })
  return read.ok ? { data: read, busy: false, failed: false, why: read.dropped.join('；') } : { data: null, busy: false, failed: true, why: read.why }
}

export const AsnExplorePreview = {
  name: 'AsnExplorePreview',
  components: { AsnExploreCats, AsnExplorePage },
  props: {
    show: { type: Object, required: true },
    loadImage: { type: Function, default: loadPreviewImage },
    openLink: { type: Function, required: true },
  },
  emits: ['why'],
  setup(props, { emit }) {
    const { computed, reactive, ref, watch } = globalThis.Vue
    const cat = ref(EXPLORE_ALL)
    const goods = ref(false)
    const srcs = reactive({})
    const images = createExploreImages({ load: path => props.loadImage(path), srcs })
    const st = computed(() => previewState(props.show))
    const cats = computed(() => exploreCats(st.value.data))
    const phone = computed(() => props.show.platform === 'phone')
    const pick = key => { cat.value = key; goods.value = false }
    watch(cats, list => { if (!list.some(c => c.key === cat.value)) cat.value = EXPLORE_ALL })
    watch(() => st.value.why, why => emit('why', why), { immediate: true })
    return { cat, cats, goods, st, phone, srcOf: images.srcOf, pick, broken: images.broken, clock: () => props.show.at, t }
  },
  template: `<div class="shell merged" :class="{ 'narrow-frame': phone, 'only-list': phone }">
    <section class="pane list-pane" v-if="phone">
      <section class="m-pgin m-body xp-host">
        <header class="m-head" :class="{ 'm-chathead': goods }">
          <button v-if="goods" class="m-icon-btn" type="button" :aria-label="t('explore.back')" @click="goods = false"><svg class="m-ic" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M15 4.5L7.5 12 15 19.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          <div class="m-head-tx"><div class="m-title">{{ goods ? t('explore.goods_all') : t('explore.title') }}</div></div>
        </header>
        <asn-explore-page head-outside :st="st" :cat="cat" :src-of="srcOf" :all-goods="goods" :clock="clock" @goods="on => goods = on" @pick="pick" @open="openLink" @broken="broken"></asn-explore-page>
      </section>
    </section>
    <template v-else>
      <div class="pane list-pane"><div class="content"><div class="list xp-side cat-list"><asn-explore-cats :cats="cats" :cat="cat" @pick="pick"></asn-explore-cats></div></div></div>
      <div class="chat-area"><div class="pane panel-pane xp-pane"><asn-explore-page wide :st="st" :cat="cat" :src-of="srcOf" :all-goods="goods" :clock="clock" @goods="on => goods = on" @pick="pick" @open="openLink" @broken="broken"></asn-explore-page></div></div>
    </template>
  </div>`,
}
