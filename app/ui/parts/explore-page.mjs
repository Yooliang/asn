import { LineIcon } from '../lib/chat/line-icons.mjs'
import { AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { t } from '../lib/i18n/t.mjs'
import {
  EXPLORE_ALL, HOME_GOODS, LEAD_ROWS, exploreCats, exploreNote, goodsIcon, goodsOf, hasAffiliate, isOwnSource, newsIcon, newsMeta, exploreNews, priceText,
} from '../lib/explore/explore-view.mjs'
import { createSeen } from '../lib/explore/explore-seen.mjs'

const OUT_ICON = 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3'

export const AsnExploreOut = {
  name: 'AsnExploreOut',
  template: `<svg class="xp-out" viewBox="0 0 24 24" aria-hidden="true"><path d="${OUT_ICON}"/></svg>`,
}

export const AsnExploreCats = {
  name: 'AsnExploreCats',
  components: { LineIcon },
  props: { cats: { type: Array, required: true }, cat: { type: String, default: EXPLORE_ALL } },
  emits: ['pick'],
  template: `<ul class="xp-cats">
    <li v-for="c in cats" :key="c.key">
      <button class="buddy guide-item xp-cat" type="button" :class="{ on: cat === c.key }" :aria-pressed="cat === c.key" @click="$emit('pick', c.key)">
        <line-icon class="xp-cat-ic" :name="c.icon"></line-icon>
        <span class="b-text"><span class="b-line"><span class="b-nick">{{ c.label }}</span></span><span class="b-psm" v-if="c.sub">{{ c.sub }}</span></span>
      </button>
    </li>
  </ul>`,
}

export const AsnExploreNews = {
  name: 'AsnExploreNews',
  components: { LineIcon, AsnExploreOut },
  props: {
    item: { type: Object, required: true },
    lead: { type: Boolean, default: false },
    cats: { type: Array, default: () => [] },
    src: { type: String, default: '' },
    now: { type: Number, default: () => Date.now() },
  },
  emits: ['open', 'broken'],
  setup(props, { emit }) {
    const { computed, ref } = globalThis.Vue
    const open = ref(false)
    const folds = computed(() => props.item.points.length > 0)
    const press = () => { if (folds.value) open.value = !open.value; else emit('open', props.item.url) }
    const showSource = computed(() => !isOwnSource(props.item.url) || open.value)
    const meta = computed(() => newsMeta(props.item, props.cats, props.now))
    return { open, folds, press, showSource, meta, newsIcon, t }
  },
  template: `<article class="xp-news" :class="lead ? 'is-lead' : 'is-row'" :data-key="item.key">
    <button class="xp-news-main" type="button" :aria-expanded="folds ? open : null" @click="press">
      <span class="xp-pic" v-if="lead"><img v-if="src" :src="src" alt="" @error="$emit('broken', item.image)"><line-icon v-else :name="newsIcon(item.category)" :size="40"></line-icon></span>
      <span class="xp-tile" v-else><line-icon :name="newsIcon(item.category)" :size="22"></line-icon></span>
      <span class="xp-news-tx"><b class="xp-news-t">{{ item.title }}</b><span class="xp-news-s">{{ item.summary }}</span></span>
    </button>
    <ul class="xp-points" v-if="open"><li v-for="p in item.points" :key="p">{{ p }}</li></ul>
    <div class="xp-news-foot"><span class="xp-meta">{{ meta }}</span><button class="xp-src" type="button" v-if="showSource" :aria-label="t('explore.source') + '：' + item.title" @click="$emit('open', item.url)">{{ t('explore.source') }}<asn-explore-out></asn-explore-out></button></div>
  </article>`,
}

export const AsnExploreGoods = {
  name: 'AsnExploreGoods',
  components: { LineIcon, AsnExploreOut },
  props: { list: { type: Array, required: true }, srcOf: { type: Function, required: true } },
  emits: ['open', 'broken'],
  setup: () => ({ goodsIcon, priceText, t }),
  template: `<ul class="xp-goods">
    <li v-for="p in list" :key="p.key">
      <button class="xp-good" type="button" :data-key="p.key" @click="$emit('open', p.url, p.key)">
        <span class="xp-pic"><img v-if="srcOf(p.image)" :src="srcOf(p.image)" alt="" @error="$emit('broken', p.image)"><line-icon v-else :name="goodsIcon(p.category)" :size="36"></line-icon></span>
        <span class="xp-good-tx">
          <b class="xp-good-t">{{ p.title }}</b>
          <span class="xp-good-shop">{{ p.shop }}</span>
          <span class="xp-tags" v-if="p.affiliate || p.sample"><span class="xp-tag" v-if="p.sample">{{ t('explore.sample') }}</span><span class="xp-tag" v-if="p.affiliate">{{ t('explore.affiliate') }}</span></span>
          <span class="xp-good-foot"><span class="xp-price">{{ priceText(p.price, p.currency) }}</span><span class="xp-leave" role="img" :aria-label="t('explore.leaves')"><asn-explore-out></asn-explore-out></span></span>
        </span>
      </button>
    </li>
  </ul>`,
}

export const AsnExploreGoodsBar = {
  name: 'AsnExploreGoodsBar',
  components: { LineIcon },
  props: { cats: { type: Array, required: true }, cat: { type: String, default: '' } },
  emits: ['pick'],
  setup: () => ({ goodsIcon, t }),
  template: `<div class="xp-goods-bar" v-if="cats.length > 1 || $slots.default" role="group" :aria-label="t('explore.goods_cats')">
    <template v-if="cats.length > 1"><button v-for="c in cats" :key="c.key" class="xp-gcat" type="button" :class="{ on: cat === c.key }" :aria-pressed="cat === c.key" @click="$emit('pick', c.key)"><span class="xp-gcat-ic"><line-icon :name="goodsIcon(c.key)" :size="22"></line-icon></span><span>{{ c.label }}</span></button></template>
    <slot></slot>
  </div>`,
}

export const AsnExplorePage = {
  name: 'AsnExplorePage',
  components: { AsnButton, AsnStatus, AsnExploreNews, AsnExploreGoods, AsnExploreGoodsBar },
  props: {
    st: { type: Object, required: true },
    cat: { type: String, default: EXPLORE_ALL },
    wide: { type: Boolean, default: false },
    srcOf: { type: Function, required: true },
    failText: { type: String, default: '' },
    allGoods: { type: Boolean, default: false },
    headOutside: { type: Boolean, default: false },
    clock: { type: Function, default: Date.now },
  },
  emits: ['pick', 'open', 'retry', 'broken', 'goods', 'seen', 'hit'],
  setup(props, { emit }) {
    const { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, ref, watch } = globalThis.Vue
    const root = ref(null)
    const goodsCat = ref('')
    const allCat = ref('')
    const more = ref(false)
    const now = ref(props.clock())
    const data = computed(() => props.st.data)
    const cats = computed(() => exploreCats(data.value))
    const news = computed(() => exploreNews(data.value, props.cat))
    const rows = computed(() => (more.value ? news.value.slice(1) : news.value.slice(1, 1 + LEAD_ROWS[props.wide ? 'wide' : 'phone'])))
    const canMore = computed(() => !more.value && news.value.length > 1 + rows.value.length)
    const goods = computed(() => (props.cat === EXPLORE_ALL ? goodsOf(data.value, goodsCat.value).slice(0, HOME_GOODS) : []))
    const goodsCats = computed(() => data.value?.productCats ?? [])
    const everyGood = computed(() => (props.allGoods ? goodsOf(data.value, allCat.value) : []))
    const goodsNote = computed(() => (hasAffiliate(props.allGoods ? everyGood.value : goods.value) ? t('explore.goods_note_affiliate') : t('explore.goods_note')))
    const note = computed(() => exploreNote(props.st))
    const go = (url, key) => { emit('hit', key); emit('open', url) }
    const seen = createSeen({ onSeen: key => emit('seen', key) })
    const look = () => seen.watch(root.value?.querySelectorAll('[data-key]') ?? [])
    onMounted(look)
    onUpdated(look)
    onBeforeUnmount(seen.stop)
    const pickGoods = key => { goodsCat.value = goodsCat.value === key ? '' : key }
    const pickAll = key => { allCat.value = allCat.value === key ? '' : key }
    let homeTop = 0
    watch(() => props.allGoods, on => {
      if (on) { homeTop = root.value?.scrollTop ?? 0; allCat.value = '' }
      void nextTick(() => { if (root.value) root.value.scrollTop = on ? 0 : homeTop })
    })
    watch(() => props.cat, () => { more.value = false; void nextTick(() => root.value?.scrollTo?.({ top: 0 })) })
    watch(data, () => { now.value = props.clock(); if (goodsCat.value && !goodsCats.value.some(c => c.key === goodsCat.value)) goodsCat.value = ''; if (allCat.value && !goodsCats.value.some(c => c.key === allCat.value)) allCat.value = ''; if (props.allGoods && !goodsCats.value.length) emit('goods', false) })
    return { root, goodsCat, allCat, everyGood, pickAll, more, now, data, cats, news, rows, canMore, goods, goodsCats, goodsNote, note, go, pickGoods, t, pick: key => emit('pick', key) }
  },
  template: `<div class="xp" :class="wide ? 'is-wide' : 'is-phone'" ref="root">
    <div class="xp-in" v-if="allGoods && data" key="goods">
      <div class="xp-back" v-if="!headOutside"><asn-button level="text" @click="$emit('goods', false)">‹ {{ t('explore.back') }}</asn-button><h1 class="xp-back-t">{{ t('explore.goods_all') }}</h1></div>
      <asn-status v-if="failText" kind="fail" :text="failText"></asn-status>
      <asn-explore-goods-bar :cats="goodsCats" :cat="allCat" @pick="pickAll"></asn-explore-goods-bar>
      <asn-explore-goods :list="everyGood" :src-of="srcOf" @open="go" @broken="p => $emit('broken', p)"></asn-explore-goods>
      <p class="xp-note">{{ goodsNote }}</p>
    </div>
    <div class="xp-in" v-else key="home">
      <h1 class="xp-title" v-if="wide">{{ t('explore.title') }}</h1>
      <asn-status v-if="failText" kind="fail" :text="failText"></asn-status>
      <asn-status v-if="note" :kind="note.kind" :text="note.text" :retry="note.retry" @retry="$emit('retry')"></asn-status>
      <template v-if="data">
        <section class="xp-ad" v-if="data.ad" :data-key="data.ad.key" :aria-label="t('explore.ad')">
          <span class="xp-pic" v-if="srcOf(data.ad.image)"><img :src="srcOf(data.ad.image)" alt="" @error="$emit('broken', data.ad.image)"></span>
          <div class="xp-ad-tx">
            <div class="xp-ad-who"><span class="xp-ad-tag">{{ t('explore.ad') }}</span><span class="xp-tag" v-if="data.ad.sample">{{ t('explore.sample') }}</span><span>{{ data.ad.shop }}</span></div>
            <h2 class="xp-ad-t">{{ data.ad.title }}</h2>
            <p class="xp-ad-s">{{ data.ad.sub }}</p>
            <asn-button class="xp-ad-go" level="primary" @click="go(data.ad.url, data.ad.key)">{{ data.ad.cta }}</asn-button>
          </div>
        </section>
        <section class="xp-sec" :aria-label="t('explore.news_title')">
          <h2 class="xp-h">{{ t('explore.news_title') }}</h2>
          <div class="xp-chips" v-if="!wide" role="group" :aria-label="t('explore.news_cats')">
            <button v-for="c in cats" :key="c.key" class="xp-chip" type="button" :class="{ on: cat === c.key }" :aria-pressed="cat === c.key" @click="pick(c.key)">{{ c.label }}</button>
          </div>
          <asn-status v-if="!news.length" kind="empty" :text="t('explore.empty')"></asn-status>
          <div class="xp-news-grid" v-else>
            <asn-explore-news lead :key="news[0].key" :item="news[0]" :cats="data.newsCats" :src="srcOf(news[0].image)" :now="now" @open="u => go(u, news[0].key)" @broken="p => $emit('broken', p)"></asn-explore-news>
            <div class="xp-rows" v-if="rows.length"><asn-explore-news v-for="x in rows" :key="x.key" :item="x" :cats="data.newsCats" :now="now" @open="u => go(u, x.key)"></asn-explore-news></div>
          </div>
          <div class="xp-more" v-if="canMore"><asn-button @click="more = true">{{ t('explore.more') }}</asn-button></div>
        </section>
        <section class="xp-sec" v-if="goods.length" :aria-label="t('explore.goods')">
          <asn-explore-goods-bar :cats="goodsCats" :cat="goodsCat" @pick="pickGoods"><asn-button v-if="wide" class="xp-goods-all" level="text" @click="$emit('goods', true)">{{ t('explore.goods_all') }} ›</asn-button></asn-explore-goods-bar>
          <asn-explore-goods :list="goods" :src-of="srcOf" @open="go" @broken="p => $emit('broken', p)"></asn-explore-goods>
          <div class="xp-goods-end" v-if="!wide"><asn-button class="xp-goods-all" level="text" @click="$emit('goods', true)">{{ t('explore.goods_all') }} ›</asn-button></div>
          <p class="xp-note">{{ goodsNote }}</p>
        </section>
      </template>
    </div>
  </div>`,
}
